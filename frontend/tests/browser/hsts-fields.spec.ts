import { expect, test, type Page } from "@playwright/test"
import { mockProject, saveBar, saveSettings, user } from "./deploy-fixture"
import { sitePreview, siteSpec } from "./fixtures/proxy/siteform"
import { json, mockProxy } from "./proxy-fixtures"
import { expectTextFits } from "./text-fit"

function policy(page: Page) {
  const fields = page.locator("[data-slot=hsts-fields]")
  return {
    fields,
    age: fields.getByRole("combobox", { name: "Remember for" }),
    include: fields.getByRole("switch", { name: "Include subdomains" }),
    preload: fields.getByRole("switch", { name: "Preload" }),
    warning: page.getByRole("dialog", { name: "Ask browsers to preload HSTS" }),
  }
}

test("a route applies the dependent changes only on confirmation and keeps a refused draft", async ({
  page,
}) => {
  await mockProject(page, { runtimePlan: { hsts: { maxAge: 86400 } } })
  const writes: unknown[] = []
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    writes.push(route.request().postDataJSON().runtime.hsts)
    await held
    await route.fulfill({
      status: 422,
      json: {
        error: {
          code: "invalid_plan",
          field: "runtime.hsts.preload",
          message: "Review this policy.",
        },
      },
    })
  })
  await page.goto("/deploy/7/settings/domains")
  const { age, fields, include, preload, warning } = policy(page)
  await expect(age).toHaveAttribute("id", "route-hsts-max-age")
  await expect(age).toHaveText("1 day")
  await expect(include).not.toBeChecked()
  await preload.press("Space")
  await expect(warning).toContainText("api.example.test")
  await expect(warning.getByRole("button", { name: "Cancel" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(warning).toHaveCount(0)
  await expect(preload).not.toBeChecked()
  await expect(include).not.toBeChecked()
  await expect(age).toHaveText("1 day")
  await expect(saveBar(page)).toHaveCount(0)

  await preload.press("Space")
  await warning.getByRole("button", { name: "Turn on preload" }).press("Enter")
  await expect(preload).toBeChecked()
  await expect(include).toBeChecked()
  await expect(age).toHaveText("1 year")
  await expect(fields.getByText("1 year · subdomains · preload")).toBeVisible()
  await age.click()
  await expect(page.getByRole("option", { name: "6 months" })).toBeDisabled()
  await expect(page.getByRole("option", { name: "2 years" })).toBeEnabled()
  await page.keyboard.press("Escape")
  expect(writes).toEqual([])
  try {
    await saveSettings(page)
    await expect(saveBar(page)).toContainText("Saving")
    await expect(saveBar(page).getByRole("button", { name: "Discard" })).toBeDisabled()
    await expect
      .poll(() => writes)
      .toEqual([{ maxAge: 31536000, includeSubDomains: true, preload: true }])
  } finally {
    release()
  }
  await expect(fields.getByRole("alert")).toHaveText("Review this policy.")
  await expect(preload).toBeChecked()
  await include.press("Space")
  await expect(preload).not.toBeChecked()
  await expect(age).toHaveText("1 year")
  await age.click()
  await expect(page.getByRole("option", { name: "6 months" })).toBeEnabled()
})

test("a viewer reads an existing route policy without any way to change it", async ({ page }) => {
  await mockProject(page, {
    runtimePlan: { hsts: { maxAge: 63072000, includeSubDomains: true, preload: true } },
  })
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/deploy/7/settings/domains")
  const { age, include, preload } = policy(page)
  await expect(age).toHaveText("2 years")
  await expect(age).toBeDisabled()
  await expect(include).toBeChecked()
  await expect(include).toBeDisabled()
  await expect(preload).toBeChecked()
  await expect(preload).toBeDisabled()
})

test("site Settings preserve a longer custom lifetime and the inverse subdomain flag", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/sites/app.example.com", (route) =>
    json(route, {
      spec: siteSpec({ hstsMaxAge: 40000000, hstsOwnNameOnly: true }),
      managed: true,
      content: "",
      warnings: [],
      enabled: true,
      digest: "app-1",
      lossless: true,
      dropped: [],
    }),
  )
  const previews: Record<string, unknown>[] = []
  await page.route("**/api/v1/proxy/sites/preview", (route) => {
    const spec = route.request().postDataJSON().spec
    previews.push(spec)
    return json(route, sitePreview(spec))
  })
  await page.goto("/proxy/sites/app.example.com?tab=settings&view=https")
  const { age, include, preload, warning } = policy(page)
  await expect(age).toHaveAttribute("id", "site-hsts-max-age")
  await expect(age).toHaveText("40000000 seconds")
  await expect(include).not.toBeChecked()
  await preload.click()
  await expect(warning).toContainText("app.example.com")
  await warning.getByRole("button", { name: "Turn on preload" }).click()
  await expect(age).toHaveText("40000000 seconds")
  await expect(include).toBeChecked()
  await expect
    .poll(() => previews.at(-1))
    .toMatchObject({ hstsPreload: true, hstsMaxAge: 40000000 })
  expect(previews.at(-1)).not.toHaveProperty("hstsOwnNameOnly")
  await include.click()
  await expect(preload).not.toBeChecked()
  await expect.poll(() => previews.at(-1)?.hstsOwnNameOnly).toBe(true)
  expect(previews.at(-1)).not.toHaveProperty("hstsPreload")
  await age.click()
  await page.getByRole("option", { name: "6 months" }).click()
  await expect.poll(() => previews.at(-1)?.hstsMaxAge).toBeUndefined()
  expect(previews.at(-1)).toMatchObject({ hsts: true, hstsOwnNameOnly: true })
})

test.describe("preload on a phone", () => {
  test.use({ viewport: { width: 320, height: 740 }, hasTouch: true })

  test("a new site keeps the long name and consequences readable before keyboard acceptance", async ({
    page,
  }) => {
    await mockProxy(page, { included: true })
    await page.goto("/proxy/new")
    const flow = page.locator('[data-slot="page"][data-register="flow"]')
    await flow
      .locator('[data-slot="flow-actions"]')
      .getByRole("button", { name: "Continue" })
      .click()
    const domain = `${"a".repeat(58)}.example.test`
    await flow.getByRole("textbox", { name: "Domains" }).fill(domain)
    const https = flow.getByRole("switch", { name: "Serve over HTTPS" })
    const { age, fields, include, preload, warning } = policy(page)
    await expect(fields).toHaveCount(0)
    await https.tap()
    await expect(age).toHaveText("6 months")
    await expect(include).toBeChecked()
    await expect(fields).toContainText("Start short")
    await include.tap()
    await page.addStyleTag({ content: "html { font-size: 150% }" })
    await preload.press("Space")
    await expect(warning).toContainText("every subdomain must serve HTTPS")
    await expect(warning).toContainText("months of browser releases")
    await expect(warning).toContainText("at least a year")
    const name = warning.getByText(domain, { exact: true })
    await name.scrollIntoViewIfNeeded()
    await expectTextFits(name)
    await expect(warning.getByRole("button", { name: "Cancel" })).toBeFocused()
    await page.keyboard.press("Tab")
    const accept = warning.getByRole("button", { name: "Turn on preload" })
    await expect(accept).toBeFocused()
    await expect(accept).toBeInViewport()
    await page.keyboard.press("Enter")
    await expect(age).toHaveText("1 year")
    await expect(include).toBeChecked()
    await expect(preload).toBeChecked()
    await https.press("Space")
    await expect(fields).toHaveCount(0)
  })
})
