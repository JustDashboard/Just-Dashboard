import { expect, test } from "@playwright/test"
import { json, mockProxy } from "./proxy-fixtures"
import { modules as streamModules } from "./fixtures/proxy/streams"
import { expectPressBox } from "./press-box"
import { mockStackDetail, STACK } from "./stack-detail-fixture"

test.use({ hasTouch: true, viewport: { width: 320, height: 640 } })

test("the missing module list stays reachable beside a narrow engine title", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/modules/**", (route) => json(route, streamModules))
  await page.goto("/proxy")
  const warning = page.getByRole("button", { name: "1 module missing" })
  await expectPressBox(warning)
  await warning.tap()
  await expect(page.getByRole("list", { name: "nginx modules" })).toBeVisible()
})

test("the stack status clears the top bar in landscape", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 })
  await mockStackDetail(page)
  await page.goto(`/docker/stacks/${STACK}`)
  const status = page.getByRole("button", { name: "1 service failing" })
  await expectPressBox(status)
  await status.tap()
  await expect(status).toHaveAttribute("aria-pressed", "true")
})
