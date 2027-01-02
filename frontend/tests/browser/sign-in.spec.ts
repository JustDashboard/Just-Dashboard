import { expect, test, type Page, type Route } from "@playwright/test"
import { expectPressBox } from "./press-box"

/**
 * Signing in, as an account meets it.
 *
 * The spine names only the steps an account has, so it is not drawn until the
 * server has answered; a forgotten password is recovered on the server, and the
 * screen says how; and an account that owes a new password is not asked again
 * for the one it typed a moment ago.
 */

const signedOut = { authenticated: false, needsTotp: false, needsEnrollment: false }

const fulfill = (route: Route, body: unknown) =>
  route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })

async function mockSignIn(page: Page, answer: Record<string, unknown>) {
  const logins: unknown[] = []
  let status: unknown = signedOut
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.slice(7)
    if (path === "/auth/login") {
      logins.push(route.request().postDataJSON())
      status = answer
    }
    await fulfill(route, status)
  })
  return { logins }
}

async function signIn(page: Page) {
  await page.goto("/login")
  await page.getByLabel("Username", { exact: true }).fill("Ion")
  await page.getByLabel("Password", { exact: true }).fill("Correct-Horse-Battery-9")
  await page.getByRole("button", { name: "Continue", exact: true }).click()
}

const spine = (page: Page) => page.getByRole("list", { name: "Progress" })

test("the spine is drawn once the server says which steps the account has", async ({ page }) => {
  await mockSignIn(page, {
    ...signedOut,
    needsTotp: true,
    user: { username: "ion", totpEnabled: true, mustChangePassword: false },
  })
  await page.goto("/login")
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible()
  await expect(spine(page)).toHaveCount(0)

  await signIn(page)
  await expect(page.getByRole("heading", { name: "Two-factor code", exact: true })).toBeVisible()
  await expect(page.getByText("Step 2 of 2")).toBeVisible()
  await expect(spine(page).getByRole("listitem")).toHaveText(["Sign in", "Code"])
})

test("a code pasted in its groups arrives as all six digits", async ({ page }) => {
  await mockSignIn(page, {
    ...signedOut,
    needsTotp: true,
    user: { username: "ion", totpEnabled: true, mustChangePassword: false },
  })
  const verified: unknown[] = []
  await page.route("**/api/v1/auth/2fa/verify", async (route) => {
    verified.push(route.request().postDataJSON())
    await fulfill(route, { ...signedOut, needsTotp: true })
  })
  await signIn(page)
  const code = page.getByLabel("Verification code", { exact: true })
  await expect(code).toBeVisible()
  // As a message or an authenticator copies it: the browser's own length
  // limit, applied before the space went, kept "12345".
  await code.fill("123 456")
  await expect(code).toHaveValue("123456")
  // Pasted over what is there, with its dash, and more than a code after it.
  await code.selectText()
  await page.keyboard.insertText("654-321 is your code, valid 10 minutes")
  await expect(code).toHaveValue("654321")
  await page.getByRole("button", { name: "Verify", exact: true }).click()
  await expect.poll(() => verified).toEqual([{ code: "654321" }])
})

test("a forgotten password points at the server's reset script", async ({ page }) => {
  await mockSignIn(page, signedOut)
  await page.goto("/login")
  await page.getByLabel("Username", { exact: true }).fill("Ion")
  await page.getByRole("button", { name: "Forgot it?", exact: true }).click()
  await expect(
    page.getByText("sudo ./scripts/reset-password.sh ion", { exact: true }),
  ).toBeVisible()
})

test.describe("password actions on touch screens", () => {
  test.use({ hasTouch: true })

  test("sign-in keeps both fields typed while the page's scripts are still arriving", async ({
    page,
  }) => {
    const { logins } = await mockSignIn(page, signedOut)
    let release = () => {}
    const scripts = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/_next/static/**/*.js", async (route) => {
      await scripts
      await route.continue()
    })
    await page.setViewportSize({ width: 390, height: 844 })
    const username = page.getByLabel("Username", { exact: true })
    const password = page.getByLabel("Password", { exact: true })
    try {
      await page.goto("/login", { waitUntil: "commit" })
      await username.fill("ion")
      await password.fill("example")
    } finally {
      release()
    }
    // Only the running app can say whether this browser can use a passkey.
    await expect(page.locator("form").getByText(/passkey/i)).toBeVisible()
    await expect(username).toHaveValue("ion")
    await expect(password).toHaveValue("example")
    expect(logins).toHaveLength(0)
    await page.getByRole("button", { name: "Continue", exact: true }).tap()
    await expect.poll(() => logins).toEqual([{ username: "ion", password: "example" }])
  })

  test("turning a short phone keeps Continue above the home indicator and preserves both fields", async ({
    page,
    browserName,
  }) => {
    await mockSignIn(page, signedOut)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/login")
    const username = page.getByLabel("Username", { exact: true })
    const password = page.getByLabel("Password", { exact: true })
    const submit = page.getByRole("button", { name: "Continue", exact: true })
    await username.fill("ion")
    await password.fill("example")
    await password.blur()
    const cdp = browserName === "chromium" ? await page.context().newCDPSession(page) : null
    for (const viewport of [
      { width: 844, height: 390 },
      { width: 568, height: 320 },
      { width: 390, height: 844 },
    ]) {
      const landscape = viewport.width > viewport.height
      const bottom = landscape ? 21 : 34
      const side = viewport.width === 844 ? 47 : 0
      await cdp?.send("Emulation.setSafeAreaInsetsOverride", {
        insets: { top: landscape ? 0 : 59, bottom, left: side, right: side },
      })
      await page.setViewportSize(viewport)
      await expect(username).toHaveValue("ion")
      await expect(password).toHaveValue("example")
      await expect(async () => {
        const user = await username.boundingBox()
        const pass = await password.boundingBox()
        const button = await submit.boundingBox()
        if (!user || !pass || !button) throw new Error("Missing sign-in control")
        if (landscape) {
          expect(user.y).toBeCloseTo(pass.y, 0)
          expect(user.x + user.width).toBeLessThan(pass.x)
        } else {
          expect(user.y + user.height).toBeLessThan(pass.y)
        }
        expect(user.y).toBeGreaterThanOrEqual(0)
        expect(button.y + button.height).toBeLessThanOrEqual(viewport.height - bottom)
      }).toPass({ timeout: 5000 })
      await expectPressBox(submit)
      await expectPressBox(page.getByRole("button", { name: "Forgot it?" }))
    }
  })

  test("a panned keyboard keeps Continue and Verify with the field in use", async ({ page }) => {
    await mockSignIn(page, {
      ...signedOut,
      needsTotp: true,
      user: { username: "ion", totpEnabled: true, mustChangePassword: false },
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/login")
    await page.getByLabel("Username", { exact: true }).fill("ion")
    const password = page.getByLabel("Password", { exact: true })
    await password.fill("fixture")
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Object.defineProperties(viewport, {
        offsetTop: { configurable: true, value: 48 },
        height: { configurable: true, value: 375 },
      })
      viewport.dispatchEvent(new Event("resize"))
    })
    const fits = async (label: string, action: string) => {
      const control = page.getByLabel(label, { exact: true })
      const button = page.getByRole("button", { name: action, exact: true })
      await expect(control).toBeFocused()
      await expect
        .poll(async () => {
          const field = await control.boundingBox()
          const submit = await button.boundingBox()
          return field && submit && field.y >= 48 && submit.y + submit.height <= 423
        })
        .toBe(true)
      await expectPressBox(button)
      return button
    }
    await (await fits("Password", "Continue")).tap()
    const code = page.getByLabel("Verification code", { exact: true })
    await code.fill("123456")
    await fits("Verification code", "Verify")
    await page.getByRole("button", { name: "Use a recovery code instead" }).tap()
    const recovery = page.getByLabel("Recovery code", { exact: true })
    await expect(recovery).toHaveValue("")
    await recovery.fill("fixture-recovery")
    await fits("Recovery code", "Verify")
    await page.getByRole("button", { name: "Use your authenticator app instead" }).tap()
    await expect(code).toHaveValue("")
  })

  test("enlarged sign-in keeps recovery clear of the password", async ({ page }) => {
    await mockSignIn(page, signedOut)
    await page.setViewportSize({ width: 320, height: 770 })
    await page.goto("/login")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const password = page.getByLabel("Password", { exact: true })
    const forgot = page.getByRole("button", { name: "Forgot it?" })
    await password.fill("example")
    await page.getByRole("button", { name: "Show password" }).tap()
    await expect(password).toHaveAttribute("type", "text")
    await expect(forgot).toHaveAttribute("aria-expanded", "false")
    const room = await password.evaluate((el) => {
      const s = getComputedStyle(el)
      return el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
    })
    expect(room).toBeGreaterThanOrEqual(120)
    await expectPressBox(forgot)
    const field = await password.boundingBox()
    const username = await page.locator("#username").boundingBox()
    expect(field!.height).toEqual(username!.height)
    const reset = await forgot.boundingBox()
    expect(reset!.y).toBeGreaterThanOrEqual(field!.y + field!.height)
    await forgot.tap()
    const command = page.getByText("sudo ./scripts/reset-password.sh USER", { exact: true })
    await expect(command).toBeVisible()
    await expect
      .poll(() => command.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1)
    await expect(page.getByRole("button", { name: "Copy command" })).toBeVisible()
    await expect(password).toHaveValue("example")
  })

  test("password visibility and reset have independent targets after rotation", async ({
    page,
  }) => {
    await mockSignIn(page, signedOut)
    await page.goto("/login")
    const password = page.getByLabel("Password", { exact: true })
    const forgot = page.getByRole("button", { name: "Forgot it?" })
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(viewport)
      await password.scrollIntoViewIfNeeded()
      const show = page.getByRole("button", { name: "Show password" })
      await expectPressBox(forgot)
      await expectPressBox(show)
      await show.tap({ position: { x: 22, y: 1 } })
      await expect(password).toHaveAttribute("type", "text")
      await expect(forgot).toHaveAttribute("aria-expanded", "false")
      await page.getByRole("button", { name: "Hide password" }).tap()
      await expect(password).toHaveAttribute("type", "password")
    }
  })
})

test("Tab reaches the password before the link for a forgotten one, still drawn on its label's row", async ({
  page,
}) => {
  await mockSignIn(page, signedOut)
  await page.goto("/login")
  const username = page.getByLabel("Username", { exact: true })
  const password = page.getByLabel("Password", { exact: true })
  const forgot = page.getByRole("button", { name: "Forgot it?", exact: true })
  await username.focus()
  await page.keyboard.press("Tab")
  await expect(password).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(page.getByRole("button", { name: "Show password", exact: true })).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(forgot).toBeFocused()

  const label = await page.locator("label[for=password]").boundingBox()
  const link = await forgot.boundingBox()
  const field = await password.boundingBox()
  expect(label && link && field).toBeTruthy()
  if (!label || !link || !field) return
  // On the label's row, at the field's right edge, and above the field.
  expect(Math.abs(link.y + link.height / 2 - (label.y + label.height / 2))).toBeLessThanOrEqual(1)
  expect(Math.abs(link.x + link.width - (field.x + field.width))).toBeLessThanOrEqual(1)
  expect(link.y + link.height).toBeLessThanOrEqual(field.y)
})

test("an account owing a new password is not asked again for the one it typed", async ({
  page,
}) => {
  const { logins } = await mockSignIn(page, {
    ...signedOut,
    needsPasswordChange: true,
    user: { username: "ion", totpEnabled: false, mustChangePassword: true },
  })
  await signIn(page)
  await expect(
    page.getByRole("heading", { name: "Change your password", exact: true }),
  ).toBeVisible()
  await expect(spine(page).getByRole("listitem")).toHaveText(["Sign in", "New password"])
  await expect(page.getByLabel("Current password", { exact: true })).toHaveCount(0)

  // The server's rule is read as the reader types, so the command waits for it.
  const change = page.getByRole("button", { name: "Change password", exact: true })
  await page.getByLabel("New password", { exact: true }).fill("short")
  await page.getByLabel("Repeat new password", { exact: true }).fill("short")
  await expect(change).toBeDisabled()
  await page.getByLabel("New password", { exact: true }).fill("Another-Horse-Battery-7")
  await page.getByLabel("Repeat new password", { exact: true }).fill("Another-Horse-Battery-7")
  await expect(change).toBeEnabled()
  expect(logins).toHaveLength(1)
})
