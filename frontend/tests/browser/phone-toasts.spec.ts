import { expect, test, type Locator, type Page } from "@playwright/test"
import { apiError } from "./github-fixture-data"
import { mockGitHubRepo } from "./github-repo-fixture"
import { json, mockProxy, vhosts } from "./proxy-fixtures"

// A real failure with an action longer than a one-word verb. The path also
// has to wrap where there is no space or punctuation to break the line.
const path = `/etc/nginx/sites-enabled/${"a".repeat(160)}.conf:7`
const output = "nginx: configuration file /etc/nginx/nginx.conf test failed"

async function refusedSite(page: Page) {
  await mockProxy(page, { included: true })
  const site = { ...vhosts[1], enabled: false }
  await page.route("**/api/v1/proxy/vhosts", (route) => json(route, [site]))
  await page.route(`**/api/v1/proxy/vhosts/${site.name}/enabled`, (route) =>
    route.fulfill({
      status: 422,
      json: {
        error: { code: "invalid_config", message: `unknown directive in ${path}`, raw: output },
      },
    }),
  )
  await page.goto("/proxy/sites")
  await page.getByRole("button", { name: `More actions for ${site.name}` }).click()
  await page.getByRole("menuitem", { name: "Enable", exact: true }).click()
  const toast = page.locator('[aria-live="polite"] [data-sonner-toast][data-type="error"]')
  await expect(toast).toHaveAttribute("data-mounted", "true")
  await expect(toast.locator("[data-description]")).toContainText(path)
  await expect(toast).toBeInViewport({ ratio: 1 })
  // A toast takes no press for its first moment (`--animate-arriving`).
  await expect(toast).not.toHaveCSS("pointer-events", "none")
  return toast
}

/** The edges have to receive a tap too, even when the next control is close by. */
async function expectTarget(button: Locator, size: number) {
  await expect(button).toBeInViewport({ ratio: 1 })
  const box = await button.evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect()
    const cx = left + width / 2
    const cy = top + height / 2
    return {
      width,
      height,
      reachable: [
        [left + 1, cy],
        [left + width - 1, cy],
        [cx, top + 1],
        [cx, top + height - 1],
      ].every(([x, y]) => el.contains(document.elementFromPoint(x, y))),
    }
  })
  expect(box.width).toBeGreaterThanOrEqual(size)
  expect(box.height).toBe(size)
  expect(box.reachable).toBe(true)
}

for (const [width, height, touch] of [
  [320, 568, true],
  [844, 390, true],
  [1440, 900, false],
] as const) {
  test.describe(`toast controls at ${width}`, () => {
    test.use({
      viewport: { width, height },
      hasTouch: touch,
      contextOptions: { reducedMotion: "reduce" },
    })

    test("a failure wraps above its action and both controls stay reachable", async ({
      page,
      browserName,
    }) => {
      const notch = width === 844 && browserName === "chromium" ? 44 : 0
      if (notch) {
        const cdp = await page.context().newCDPSession(page)
        await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { right: notch } })
      }
      const toast = await refusedSite(page)
      const box = (await toast.boundingBox())!
      expect(box.x + box.width).toBeLessThanOrEqual(width - notch)
      const action = toast.getByRole("button", { name: "Show nginx output" })
      const close = toast.getByRole("button", { name: "Close toast", exact: true })
      const font = await page.evaluate(() => getComputedStyle(document.body).fontFamily)
      for (const words of [
        toast.locator("[data-title]"),
        toast.locator("[data-description]"),
        action,
      ]) {
        await expect(words).toHaveCSS("font-family", font)
        // The body size: a phone's, on its side too, is a step larger.
        await expect(words).toHaveCSS("font-size", touch ? "15px" : "14px")
        await expect(words).toHaveCSS("line-height", "20px")
      }
      const copy = toast.locator("[data-content]")
      expect(await copy.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      // A separate icon cell would indent the reason and recovery action,
      // even after the title has scrolled out of view.
      await expect(toast.locator("[data-icon]")).toHaveCount(0)
      const mark = (await copy.locator("[data-title] svg").boundingBox())!
      const reason = await copy.locator("[data-description]").evaluate((node) => {
        const range = document.createRange()
        range.selectNodeContents(node)
        return Array.from(range.getClientRects(), (line) => line.left)
      })
      expect(reason.length).toBeGreaterThan(1)
      for (const x of reason) expect(x).toBeCloseTo(mark.x, 0)
      expect((await action.boundingBox())!.x).toBeCloseTo(mark.x, 0)
      const words = (await copy.boundingBox())!
      expect((await action.boundingBox())!.y).toBeGreaterThanOrEqual(words.y + words.height)
      await expectTarget(close, touch ? 44 : 32)
      await expectTarget(action, touch ? 44 : 32)
      if (touch) await action.tap()
      else await action.press("Enter")
      await expect(page.getByRole("dialog", { name: /nginx output/ })).toContainText(output)
    })
  })
}

test("a toast that is swiped away goes on the way it was sent", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const toast = await refusedSite(page)
  // Halfway through the fifth of a second in which it leaves: where it is drawn then.
  const leaving = toast.evaluate(
    (el) =>
      new Promise<{ left: number; opacity: number }>((done) => {
        new MutationObserver((_, watch) => {
          if (el.dataset.swipeOut !== "true") return
          watch.disconnect()
          const out = el.getAnimations().find((one) => one instanceof CSSAnimation)!
          out.pause()
          out.currentTime = 100
          done({
            left: el.getBoundingClientRect().left,
            opacity: Number(getComputedStyle(el).opacity),
          })
        }).observe(el, { attributeFilter: ["data-swipe-out"] })
      }),
  )
  const box = (await toast.boundingBox())!
  const [x, y] = [box.x + 20, box.y + box.height - 6]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 60, y, { steps: 3 })
  await page.mouse.move(x + 120, y, { steps: 3 })
  await page.mouse.up()
  const { left, opacity } = await leaving
  expect(left).toBeGreaterThan(box.x + 180)
  expect(opacity).toBeLessThan(0.9)
  await expect(toast).toHaveCount(0)
})

test.describe("a long refusal above Save", () => {
  test.use({
    viewport: { width: 320, height: 568 },
    hasTouch: true,
    contextOptions: { reducedMotion: "reduce" },
  })

  test("the reason scrolls, leaving Close and Save inside the safe area", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "the inset is emulated through Chromium's protocol")
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 20, bottom: 34 } })
    await mockGitHubRepo(page)
    const reason = "The name is already in use on this account. ".repeat(20)
    let attempts = 0
    await page.route("**/repos/northwind/api", (route) => {
      if (route.request().method() !== "PATCH") return route.fallback()
      return apiError(route, 422, "github_validation", ++attempts === 1 ? reason : "Name reserved")
    })
    await page.goto("/github/northwind/api?account=1&tab=settings")
    await page
      .getByRole("form", { name: "Repository settings" })
      .getByLabel("Name")
      .fill("storefront")
    const save = page.getByRole("button", { name: "Save", exact: true })
    await save.tap()
    const toasts = page.locator("[data-sonner-toast]")
    const toast = toasts.filter({ hasText: "already in use" })
    await expect(toast).toContainText("GitHub did not save the settings")
    await expect(toast).toHaveAttribute("data-mounted", "true")
    await expect(save).toBeEnabled()
    // The bar already accounts for the home indicator. Wait for its measured
    // height to settle as it goes from Saving back to Save.
    await expect
      .poll(() =>
        toast.evaluate((el) => {
          const bar = document.querySelector("[data-slot=floating-bar]")!
          return bar.getBoundingClientRect().top - el.getBoundingClientRect().bottom
        }),
      )
      .toBeCloseTo(12, 0)
    expect((await toast.boundingBox())!.y).toBeGreaterThanOrEqual(20)
    const copy = toast.locator("[data-content]")
    await expect(copy).toHaveCSS("overflow-y", "auto")
    // A real pan cancels the pointer. It must scroll the explanation without
    // leaving the toast's swipe target over the next Save.
    const words = (await copy.boundingBox())!
    const x = words.x + words.width / 2
    for (let step = 0; step <= 10; step++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: step === 0 ? "touchStart" : "touchMove",
        touchPoints: [{ x, y: words.y + words.height * (0.75 - step * 0.05) }],
      })
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    await expect.poll(() => copy.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    await expect(toast).toHaveAttribute("data-swiping", "false")
    // The words coast on after the finger lifts, and a tap in that time only
    // stops them, wherever it lands, as on any phone.
    await copy.evaluate(
      (el) =>
        new Promise<void>((done) => {
          let [last, still] = [-1, 0]
          const look = () => {
            still = el.scrollTop === last ? still + 1 : 0
            last = el.scrollTop
            if (still > 10) done()
            else requestAnimationFrame(look)
          }
          look()
        }),
    )
    const close = toast.getByRole("button", { name: "Close toast", exact: true })
    await expectTarget(close, 44)
    await save.tap()
    const retry = toasts.filter({ hasText: "Name reserved" })
    await expect(retry).toHaveAttribute("data-front", "true")
    await retry.getByRole("button", { name: "Close toast", exact: true }).tap()
    await expect(toast).toHaveAttribute("data-front", "true")
    await close.tap()
    await expect(toasts).toHaveCount(0)
    await expect(save).toBeEnabled()
  })
})
