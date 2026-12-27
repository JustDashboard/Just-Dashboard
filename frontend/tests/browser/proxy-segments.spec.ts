import { expect, test, type Locator } from "@playwright/test"
import { certbotState } from "./fixtures/proxy/certs"
import { expectPressBoxes } from "./press-box"
import { json, mockProxy } from "./proxy-fixtures"

test.use({ hasTouch: true, viewport: { width: 390, height: 780 } })

/** The track can fit even when the longest word falls outside its own button. */
async function expectPhoneChoices(group: Locator, labels: string[]) {
  const page = group.page()
  await expect(group.getByRole("radio")).toHaveText(labels)
  await page.evaluate(() => document.fonts.ready)
  // A form keeps its focused field visible through a size change. Move
  // focus from the first input to the control we're resizing.
  await group.getByRole("radio", { checked: true }).focus()
  for (const [width, scale] of [
    [390, 100],
    [360, 100],
    [320, 100],
    [320, 125],
  ]) {
    await page.setViewportSize({ width, height: 780 })
    // Larger default text can take a second row. The face must follow it.
    const style = await page.addStyleTag({ content: `:root { font-size: ${scale}% }` })
    await group.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
    await expect(group).toBeInViewport({ ratio: 1 })
    await expectPressBoxes(group.locator("button:enabled"))
    const outside = await group.getByRole("radio").evaluateAll((buttons) =>
      buttons.flatMap((button) => {
        const box = button.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(button)
        const text = range.getBoundingClientRect()
        return text.left < box.left + 1 || text.right > box.right - 1 ? [button.textContent] : []
      }),
    )
    expect.soft(outside, `Labels beyond their buttons at ${width}px and ${scale}%`).toEqual([])
    await expect
      .poll(() =>
        group.evaluate((el) => {
          const active = el.querySelector('[aria-checked="true"]')?.getBoundingClientRect()
          const face = el.querySelector("[data-slot=toggle-group-face]")?.getBoundingClientRect()
          return (
            active &&
            face &&
            Math.abs(active.top - face.top) < 1 &&
            Math.abs(active.left - face.left) < 1 &&
            Math.abs(active.right - face.right) < 1
          )
        }),
      )
      .toBe(true)
    await style.evaluate((el) => el.parentNode?.removeChild(el))
  }
}

test("Certbot methods fit a phone, including an unavailable plugin", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/certificates/certbot", (route) =>
    json(route, certbotState({ runtime: { onHost: true, plugins: ["nginx", "webroot"] } })),
  )
  await page.goto("/proxy/certificates")
  await page.getByRole("button", { name: "Issue certificate", exact: true }).tap()
  const group = page.getByRole("radiogroup", { name: "How to prove control" })
  await expect(group.getByRole("radio", { name: "Standalone" })).toBeDisabled()
  await expect(group.getByRole("radio", { name: "Through nginx" })).toBeChecked()
  await expectPhoneChoices(group, ["Through nginx", "A folder", "Standalone", "DNS"])
  await group.getByRole("radio", { name: "A folder" }).tap()
  await expect(group.getByRole("radio", { name: "A folder" })).toBeChecked()
})

test("all four auth servers fit a phone after changing the provider", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/sites/app.example.com?tab=settings&view=access")
  await page.getByRole("switch", { name: "Sign in through an auth server" }).tap()
  const group = page.getByRole("radiogroup", { name: "Auth server" })
  const provider = group.getByRole("radio", { name: "oauth2-proxy" })
  await provider.tap()
  await expect(provider).toBeChecked()
  await expectPhoneChoices(group, ["Authelia", "Authentik", "oauth2-proxy", "Other"])
  // The help button below used to intercept presses on the lower edge of Authentik.
  const help = page.locator('label[for="site-sso-verify"] + [data-slot="explain"]')
  await expectPressBoxes(help)
  await help.tap()
  await expect(page.getByText(/Where nginx asks, with the visitor/).first()).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(provider).toBeChecked()
  await expect(page.getByLabel("Check address", { exact: true })).toHaveValue(/\/oauth2\/auth$/)
})
