import { expect, test, type Page } from "@playwright/test"
import { mockStackDetail } from "./stack-detail-fixture"

const files = "/docker/stacks/shop?tab=files"
const reads = (page: Page) => page.getByRole("navigation", { name: "What compose reads" })
const read = (page: Page, path: string) => reads(page).locator(`[data-stack-read="${path}"]`)
const entry = (page: Page, path: string) =>
  page.locator(`[data-file-listing] [data-entry-path="${path}"]`)

test.describe("Files on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("a choice from another mount opens the requested folder or file on the first tap", async ({
    page,
  }) => {
    await mockStackDetail(page)
    await page.goto(files)
    const bar = page.getByRole("navigation", { name: "Files" })
    const choose = async (path: string) => {
      await bar.getByRole("button", { name: "Reads" }).tap()
      await read(page, path).tap()
      await expect(reads(page)).toBeHidden()
    }
    await choose("/srv/media")
    await expect(entry(page, "/srv/media/banner.png")).toBeVisible()
    await choose("nginx")
    await expect(entry(page, "/srv/shop/nginx/default.conf")).toBeVisible()
    // A return from a slow mount must work even if its listing never arrived.
    await page.route("**/api/v1/files/list**", (route) => {
      if (new URL(route.request().url()).searchParams.get("path") === "/srv/media") return
      return route.fallback()
    })
    const requested = page.waitForRequest(
      (request) =>
        request.url().includes("/files/list") &&
        new URL(request.url()).searchParams.get("path") === "/srv/media",
    )
    await choose("/srv/media")
    await requested
    await choose(".env")
    await expect(entry(page, "/srv/shop/.env")).toHaveAttribute("tabindex", "0")
  })

  test("closing a file mounted outside the stack returns to its Reads row", async ({ page }) => {
    await mockStackDetail(page)
    await page.route("**/api/v1/docker/stacks/shop/config", (route) =>
      route.fulfill({
        json: {
          content:
            "services:\n  web:\n    volumes:\n      - /srv/media/banner.png:/etc/banner.png:ro\n",
        },
      }),
    )
    await page.goto(files)
    await page
      .getByRole("navigation", { name: "Files" })
      .getByRole("button", { name: "Reads" })
      .tap()
    const launcher = read(page, "/srv/media/banner.png")
    await launcher.tap()
    const viewer = page.getByRole("dialog")
    await expect(viewer).toBeVisible()
    await viewer.getByRole("button", { name: "Close", exact: true }).click()
    await expect(launcher).toBeFocused()
    await expect(launcher).toBeInViewport()
  })

  test("a tap explains a missing mount and shows the full path and target", async ({ page }) => {
    await mockStackDetail(page)
    await page.goto(files)
    await page
      .getByRole("navigation", { name: "Files" })
      .getByRole("button", { name: "Reads" })
      .tap()
    await expect(read(page, "uploads")).toContainText("Missing")
    const details = reads(page).getByRole("button", { name: "Details for uploads" })
    await details.tap()
    const tip = page.getByRole("dialog", { name: "Details for uploads" })
    await expect(tip).toContainText("/srv/shop/uploads")
    await expect(tip).toContainText("Docker creates it empty, owned by root")
    await expect(tip).toContainText("api: /app/uploads")
    await page.keyboard.press("Escape")
    await expect(tip).toBeHidden()
    await expect(reads(page)).toBeVisible()
  })
})

test("a failed Compose read can be retried without losing the open folder", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route(
    "**/api/v1/docker/stacks/shop/config",
    (route) => route.fulfill({ status: 503, json: { error: { message: "Read failed" } } }),
    { times: 1 },
  )
  await page.goto(files)
  await expect(reads(page).getByRole("alert")).toContainText("Could not read the Compose file")
  await entry(page, "/srv/shop/nginx").locator("[data-file-name]").dblclick()
  await expect(entry(page, "/srv/shop/nginx/default.conf")).toBeVisible()
  await reads(page).getByRole("button", { name: "Try again" }).click()
  await expect(read(page, "nginx")).toHaveAttribute("aria-current", "location")
  await expect(entry(page, "/srv/shop/nginx/default.conf")).toBeVisible()
  await expect(reads(page).getByRole("alert")).toHaveCount(0)
})

test("a failed folder has its own retry and leaves the paths usable", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route(
    "**/api/v1/files/list**",
    (route) => route.fulfill({ status: 503, json: { error: { message: "Read failed" } } }),
    { times: 1 },
  )
  await page.goto(files)
  const issue = page.getByRole("alert").filter({ hasText: "Could not read this folder" })
  await expect(issue).toBeVisible()
  await expect(read(page, "nginx")).toBeEnabled()
  await issue.getByRole("button", { name: "Try again" }).click()
  await expect(entry(page, "/srv/shop/nginx")).toBeVisible()
  await expect(issue).toBeHidden()
})

test("a long path set at runtime is readable with a keyboard", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1280, height: 900 })
  const path = "${CERTS_DIR}/live/" + "site-".repeat(25) + "cert.pem"
  await page.route("**/api/v1/docker/stacks/shop/config", (route) =>
    route.fulfill({
      json: { content: `services:\n  web:\n    volumes:\n      - ${path}:/etc/cert.pem:ro\n` },
    }),
  )
  await page.goto(files)
  const details = reads(page).getByRole("button", { name: `Details for ${path}` })
  await details.focus()
  const tip = page.getByRole("tooltip")
  await expect(tip).toContainText(path)
  await expect(tip).toContainText("from a variable")
  await expect(tip).toContainText("web: /etc/cert.pem")
  for (const area of [reads(page), tip]) {
    expect(await area.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
})

for (const touch of [false, true]) {
  test.describe(`Stack Files links on ${touch ? "a phone" : "desktop"}`, () => {
    test.use({
      viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      hasTouch: touch,
      isMobile: touch,
    })

    test("the working directory opens until a Compose read is chosen", async ({ page }) => {
      await mockStackDetail(page)
      const listed = new Set<string | null>()
      page.on("request", (request) => {
        const url = new URL(request.url())
        if (url.pathname === "/api/v1/files/list") listed.add(url.searchParams.get("path"))
      })
      const root = "/srv/shop"
      const file = `${root}/.env`
      const item = entry(page, file)
      const folder = `${root}/nginx`
      // Check requests as well as the final view so a fallback cannot hide a wrong first read.
      const other = "/srv/media"
      const address = (path: string, child: string) =>
        `${files}&${new URLSearchParams({ path, entry: child })}`
      for (const target of [
        address(other, `${other}/banner.png`),
        address(folder, `${folder}/default.conf`),
      ]) {
        listed.clear()
        await page.goto(target)
        await expect(item).toBeVisible()
        await expect(page).toHaveURL(target)
        expect([...listed]).toEqual([root])
      }

      // A real child of the current root must still wait for an explicit choice.
      const here = address(root, file)
      listed.clear()
      await page.goto(here)
      await expect(item).toHaveAttribute("tabindex", "-1")
      await expect(page).toHaveURL(here)
      expect([...listed]).toEqual([root])
      if (touch) {
        const bar = page.getByRole("navigation", { name: "Files" })
        await bar.getByRole("button", { name: "Reads" }).tap()
        await read(page, ".env").tap()
      } else {
        await read(page, ".env").click()
      }
      await expect(item).toHaveAttribute("tabindex", "0")
      const open = entry(page, folder).locator("[data-file-name]")
      if (touch) await open.tap()
      else await open.dblclick()
      await expect(entry(page, `${folder}/default.conf`)).toBeVisible()
      expect([...listed]).toEqual([root, folder])
      await expect(page).toHaveURL(here)
    })
  })
}
