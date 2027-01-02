import { expect, test } from "@playwright/test"
import { containers, N8N } from "./container-page-fixture"
import { json, mockProject, now } from "./deploy-fixture"
import { HEAD_SHA, mockGitHubRepo } from "./github-repo-fixture"
import { expectPressBox } from "./press-box"
import { mockServices } from "./services-fixture"

test.beforeEach(async ({ context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
})

test("copying a short container id leaves the runtime row closed", async ({ page }) => {
  const container = containers.find((row) => row.id === N8N)!
  await mockProject(page, {
    normalized: true,
    runtime: {
      status: "available",
      observedAt: now,
      services: [
        {
          containerId: N8N,
          name: container.name,
          releaseId: 20,
          liveRelease: true,
          state: "running",
          health: "healthy",
          imageId: "sha256:abc",
        },
      ],
    },
  })
  await page.route("**/api/v1/docker/containers/", (route) => json(route, [container]))
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/stats\/stream/, () => {})
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto("/deploy/7/runtime")
  const id = page.getByRole("button", { name: `Copy ${N8N}`, exact: true })
  await expect(id).toHaveText(N8N.slice(0, 12))
  await expectPressBox(id, 24)
  await page.evaluate(() => navigator.clipboard.writeText("before selection"))
  const text = (await id.locator("span").boundingBox())!
  const y = text.y + text.height / 2
  await page.mouse.move(text.x + 1, y)
  await page.mouse.down()
  await page.mouse.move(text.x + text.width - 1, y, { steps: 8 })
  await page.mouse.up()
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(N8N.slice(0, 12))
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("before selection")
  await expect(page).toHaveURL(/\/deploy\/7\/runtime$/)
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  await id.click()
  await expect(page.getByText("Container id copied", { exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(N8N)
  await expect(page).toHaveURL(/\/deploy\/7\/runtime$/)
})

test.describe("a value under a finger", () => {
  test.use({ viewport: { width: 390, height: 840 }, hasTouch: true, isMobile: true })

  test("the service suffix copies the whole unit", async ({ page }) => {
    await mockServices(page)
    await page.goto("/processes/services/nginx.service")
    const unit = page.getByRole("button", { name: "Copy nginx.service", exact: true })
    await expect(unit).toHaveText(".service")
    await expectPressBox(unit)
    await unit.tap()
    await expect(page.getByText("Unit name copied", { exact: true })).toBeVisible()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("nginx.service")
  })

  test("the short SHA stays put and a late clipboard reply cannot undo a refusal", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.goto("/github/northwind/api?account=1&tab=commits")
    const sha = page.locator(`[data-sha="${HEAD_SHA}"] [data-slot=copy-identifier]`)
    await expect(sha).toHaveAccessibleName(`Copy ${HEAD_SHA}`)
    await expect(sha).toHaveText(HEAD_SHA.slice(0, 7))
    await expectPressBox(sha)
    const box = await sha.boundingBox()
    await sha.tap()
    await expect(sha).toHaveAccessibleName(`Copy ${HEAD_SHA}, copied`)
    expect(await sha.boundingBox()).toEqual(box)
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(HEAD_SHA)
    // A permission prompt for one write may still be open when a later press fails.
    const pending = await page.evaluateHandle(() => {
      const { promise, resolve } = Promise.withResolvers<void>()
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => promise },
      })
      return resolve
    })
    await sha.tap()
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { value: undefined })
    })
    await sha.tap()
    await expect(page.getByText("Could not copy", { exact: true })).toBeVisible()
    await expect(sha).toHaveAccessibleName(`Copy ${HEAD_SHA}`)
    await pending.evaluate(async (allow) => {
      allow()
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    })
    await pending.dispose()
    await expect(sha).toHaveAccessibleName(`Copy ${HEAD_SHA}`)
    await expect(sha).toHaveText(HEAD_SHA.slice(0, 7))
    await expect(page).toHaveURL(/\/github\/northwind\/api\?account=1&tab=commits$/)
  })
})
