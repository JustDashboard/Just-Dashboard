import { expect, test, type Locator, type Page, type Request } from "@playwright/test"
import { siteSpec } from "./fixtures/proxy/siteform"
import { expectTextFits } from "./text-fit"
import { expectPressBox } from "./press-box"
import { expectPhoneScreen } from "./phone-screen"
import {
  availability,
  certs,
  json,
  mockProxy,
  mockShowcase,
  now,
  scan,
  user,
} from "./proxy-fixtures"
import { fleet, requestResult } from "./fixtures/proxy/tls-views"
import { openPageViews } from "./page-views"
import { risen } from "./risen"

/**
 * The TLS report and the watch list, checked for the things they once said
 * that were not true: a watched mail server's link scanned the wrong port, a
 * pasted URL was watched as a host called "https", a service that is not a
 * website was told it lacked HSTS, a redirect through www read as no redirect,
 * and an error sat under the initial suggestions.
 */

/** Answers every scan with `report` and keeps each request it answered. */
async function scans(page: Page, report: (url: URL) => object = () => scan) {
  const seen: URL[] = []
  await page.route("**/api/v1/certificates/scan**", (route) => {
    const url = new URL(route.request().url())
    seen.push(url)
    return json(route, report(url))
  })
  return seen
}

const readOnly = { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }

test("at 200% text the entire Scan command fits both before and after entering an endpoint", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockProxy(page, { included: true })
  const seen = await scans(page)
  await page.goto("/proxy/tls")
  await page.addStyleTag({ content: "html{font-size:32px !important}" })
  const scan = page.getByRole("button", { name: "Scan", exact: true })
  const check = async () => {
    await scan.evaluate((el) => el.scrollIntoView({ block: "center" }))
    await expect(scan).toBeInViewport({ ratio: 1 })
    await expectTextFits(scan)
    expect(
      await scan.evaluate(
        (el) =>
          el.getBoundingClientRect().right <= el.closest("form")!.getBoundingClientRect().right + 1,
      ),
    ).toBe(true)
  }
  await expect(scan).toBeDisabled()
  await risen(page)
  await check()
  await page.getByLabel("Domain to scan").fill("app.example.com")
  await page.getByLabel("port", { exact: true }).fill("65535")
  await expect(scan).toBeEnabled()
  await check()
  await scan.click()
  await expect.poll(() => seen.map((url) => url.searchParams.get("port"))).toEqual(["65535"])
})

for (const width of [390, 1440]) {
  test.describe(`TLS finding links at ${width}px`, () => {
    const phone = width === 390
    test.use({ hasTouch: phone, viewport: { width, height: 844 } })

    test("a fragment opens the evidence on a client link, Forward and reload", async ({ page }) => {
      await mockProxy(page, { included: true })
      const seen = await scans(page)
      const report = "/proxy/tls?domain=app.example.com"
      const title = page.getByRole("button", { name: "HSTS is not set" })
      const evidence = page.getByRole("dialog", {
        name: phone ? "Finding details" : "HSTS is not set",
      })
      const check = async () => {
        await expect(page).toHaveURL(`${report}#finding-hsts`)
        await expect(evidence).toContainText(scan.findings[0].advice)
        await expect(evidence.getByRole("button", { name: "Copy link" })).toBeFocused()
        if (phone) {
          await expectPhoneScreen(evidence, "task", width, 844)
          await evidence.getByRole("button", { name: "Close", exact: true }).tap()
        } else {
          await expect(evidence).not.toHaveAttribute("data-phone-screen")
          await page.keyboard.press("Escape")
        }
        await expect(evidence).toHaveCount(0)
        await expect(title).toBeFocused()
        await expect(title).toBeInViewport({ ratio: 1 })
        await title.click({ trial: true })
      }

      await page.goto(report)
      await expect(title).toHaveAttribute("aria-expanded", "false")
      await risen(page)
      // Like a client link to the same report, this changes only the fragment.
      await page.evaluate(() => history.pushState(history.state, "", "#finding-hsts"))
      await check()
      await page.goBack()
      await expect(page).toHaveURL(report)
      await expect(page.locator("#finding-hsts [aria-current]")).toHaveCount(0)
      await page.goForward()
      await check()
      expect(seen).toHaveLength(1)
      await page.reload()
      await check()
      expect(seen).toHaveLength(2)
    })
  })
}

test("a TLS remedy previews a long change before applying and returns to its finding", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await scans(page, () => ({
    ...scan,
    findings: [{ ...scan.findings[0], fix: "hsts" }],
    origin: {
      state: "current",
      match: "exact",
      site: "app.example.com",
      detail: "nginx serves the current file.",
    },
  }))
  await page.route("**/api/v1/proxy/sites/app.example.com", (route) =>
    json(route, { spec: siteSpec({ hsts: false }), managed: true, content: "server {\n}\n" }),
  )
  await page.route("**/api/v1/proxy/sites/preview", (route) =>
    json(route, {
      content: `server {\n  add_header Strict-Transport-Security "max-age=31536000"; # ${"a".repeat(130)}\n}\n`,
    }),
  )
  const saves: string[] = []
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/proxy/sites/")
      saves.push(request.url())
  })
  await page.goto("/proxy/tls?domain=app.example.com")
  const action = page.locator('[data-finding="hsts"]').getByRole("button", { name: "Turn on HSTS" })
  await action.press("Enter")
  const panel = page.getByRole("dialog", { name: "Turn on HSTS" })
  await expect(panel.getByText(/Scroll sideways/)).toBeVisible()
  await expect(panel.getByRole("button", { name: "Save, reload and scan again" })).toBeEnabled()
  const diff = panel.locator("pre")
  expect(
    await diff.evaluate((el) => {
      el.scrollLeft = el.scrollWidth
      return el.scrollLeft
    }),
  ).toBeGreaterThan(0)
  await panel.getByRole("button", { name: "Cancel" }).click()
  await expect(action).toBeFocused()
  expect(saves).toEqual([])
})

test.describe("a TLS scan on a phone", () => {
  test.use({ hasTouch: true })

  test("the request scheme and following help do not share a touch target", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockProxy(page, { included: true })
    await page.goto("/proxy/tls?tool=request")
    const scheme = page.getByRole("radio", { name: "https", exact: true })
    await scheme.evaluate((el) => el.scrollIntoView({ block: "center" }))
    await expectPressBox(scheme)
    const help = page
      .getByText("Connect to", { exact: true })
      .locator("xpath=..")
      .getByRole("button", { name: "What this setting does" })
    await expectPressBox(help)
  })

  test("each fleet checkbox keeps its touch area apart from search and the endpoint", async ({
    page,
  }) => {
    await mockFleet(page)
    await page.goto("/proxy/tls?view=fleet")
    const master = page.getByRole("checkbox", { name: "Select every target shown" })
    const search = page.getByLabel("Search TLS targets")
    const endpoint = page.getByText("mail.example.com:993", { exact: true })
    for (const [width, height] of [
      [320, 568],
      [360, 800],
      [430, 932],
      [820, 1180],
      [844, 390],
    ]) {
      await page.setViewportSize({ width, height })
      await expect(master).toBeEnabled()
      await master.evaluate((el) => el.scrollIntoView({ block: "center" }))
      await expectPressBox(master)
      await master.tap()
      await expect(
        page.getByRole("checkbox", { name: "Select mail.example.com:993" }),
      ).toBeChecked()
      await master.tap()
      await expect(master).not.toBeChecked()
      await expectTextFits(endpoint, { scroll: true })
      await search.fill("no-such-name")
      await expect(master).toBeDisabled()
      await master.evaluate((el) => el.scrollIntoView({ block: "center" }))
      await expectPressBox(master)
      await search.clear()
    }
  })

  test("a five-digit port fits beside the domain on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 780 })
    await mockShowcase(page)
    await page.goto("/proxy/tls")
    const port = page.getByLabel("port", { exact: true })
    await port.fill("65535")
    await page.evaluate(() => document.fonts.ready)
    expect(await port.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })

  test("both parts of the target stay editable at double text", async ({ page }) => {
    await mockShowcase(page)
    await page.goto("/proxy/tls")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const domain = page.getByLabel("Domain to scan")
    const port = page.getByLabel("port", { exact: true })
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 780 })
      for (const input of [domain, port]) {
        await input.scrollIntoViewIfNeeded()
        await expect(input).toBeInViewport({ ratio: 1 })
        await expectPressBox(input)
        await input.tap()
        await expect(input).toBeFocused()
      }
    }
    await domain.fill("app.example.com")
    await port.fill("10443")
    await expect(page.getByText("Scans app.example.com, port 10443")).toBeVisible()
  })
})

test("a watched endpoint's link scans the port it names", async ({ page }) => {
  await mockShowcase(page)
  const seen = await scans(page, (url) => ({
    ...scan,
    domain: url.searchParams.get("domain"),
    port: Number(url.searchParams.get("port")),
  }))
  await page.goto("/proxy/certificates?tab=watched")
  await page
    .getByRole("list", { name: "Watched domains" })
    .getByRole("link", { name: "Inspect mail.example.com:993" })
    .click()
  await expect(page).toHaveURL(/\/proxy\/tls\?domain=mail\.example\.com%3A993$/)
  await expect(page.getByRole("heading", { name: "mail.example.com:993" })).toBeVisible()
  expect(seen).toHaveLength(1)
  expect(seen[0].searchParams.get("domain")).toBe("mail.example.com")
  expect(seen[0].searchParams.get("port")).toBe("993")
  await expect(page.getByLabel("Domain to scan")).toHaveValue("mail.example.com:993")
  // The port is in the address, and the port field shows it without holding it.
  await expect(page.getByLabel("port", { exact: true })).toHaveValue("")
  await expect(page.getByLabel("port", { exact: true })).toHaveAttribute("placeholder", "993")
})

test("a link may give the port beside the name, and is rewritten the way links spell it", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const seen = await scans(page, (url) => ({
    ...scan,
    domain: url.searchParams.get("domain"),
    port: Number(url.searchParams.get("port")),
  }))
  await page.goto("/proxy/tls?domain=mail.example.com&port=993")
  await expect(page).toHaveURL(/\/proxy\/tls\?domain=mail\.example\.com%3A993$/)
  await expect(page.getByRole("heading", { name: "mail.example.com:993" })).toBeVisible()
  await page.waitForLoadState("networkidle")
  // The same target in another spelling is not a second scan.
  expect(seen).toHaveLength(1)
  expect(seen[0].searchParams.get("domain")).toBe("mail.example.com")
  expect(seen[0].searchParams.get("port")).toBe("993")

  const address = encodeURIComponent("https://App.Example.com/login")
  await page.goto(`/proxy/tls?domain=${address}#finding-hsts`)
  await expect(page).toHaveURL("/proxy/tls?domain=app.example.com#finding-hsts")
  await expect(page.getByRole("dialog", { name: "HSTS is not set" })).toBeVisible()
  await page.waitForLoadState("networkidle")
  expect(seen).toHaveLength(2)
  expect(seen[1].searchParams.get("domain")).toBe("app.example.com")
})

test("the address follows each scan, so Back and reload ask again", async ({ page }) => {
  await mockProxy(page, { included: true })
  const seen = await scans(page, (url) => ({
    ...scan,
    domain: url.searchParams.get("domain"),
    port: Number(url.searchParams.get("port")),
  }))
  await page.goto("/proxy/tls")
  const field = page.getByLabel("Domain to scan")
  const port = page.getByLabel("port", { exact: true })
  const button = page.getByRole("button", { name: "Scan", exact: true })

  await field.fill("app.example.com")
  await button.click()
  await expect(page).toHaveURL(/\/proxy\/tls\?domain=app\.example\.com$/)
  await expect(page.getByRole("heading", { name: "app.example.com" })).toBeVisible()

  await field.fill("mail.example.com")
  await port.fill("993")
  await button.click()
  await expect(page).toHaveURL(/\/proxy\/tls\?domain=mail\.example\.com%3A993$/)
  await expect(page.getByRole("heading", { name: "mail.example.com:993" })).toBeVisible()
  await expect(field).toHaveValue("mail.example.com:993")
  await expect(port).toHaveValue("")
  expect(
    seen.map((url) => `${url.searchParams.get("domain")}:${url.searchParams.get("port")}`),
  ).toEqual(["app.example.com:443", "mail.example.com:993"])

  // Back is the last report, asked again, with its target in the fields.
  await page.goBack()
  await expect(page).toHaveURL(/\/proxy\/tls\?domain=app\.example\.com$/)
  await expect(page.getByRole("heading", { name: "app.example.com" })).toBeVisible()
  await expect(field).toHaveValue("app.example.com")
  await expect(port).toHaveValue("")
  await expect.poll(() => seen.length).toBe(3)
  expect(seen[2].searchParams.get("domain")).toBe("app.example.com")

  await page.goForward()
  await expect(field).toHaveValue("mail.example.com:993")
  await expect(port).toHaveValue("")
  await expect.poll(() => seen.length).toBe(4)

  await page.reload()
  await expect(page.getByRole("heading", { name: "mail.example.com:993" })).toBeVisible()
  await expect.poll(() => seen.length).toBe(5)
  expect(seen[4].searchParams.get("port")).toBe("993")

  // A bare visit asks nothing.
  await page.goto("/proxy/tls")
  await expect(page.getByRole("group", { name: "Suggested sites" })).toBeVisible()
  await page.waitForLoadState("networkidle")
  expect(seen).toHaveLength(5)
})

test("the field says what it will scan, and a port that disagrees is refused before sending", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  const seen = await scans(page)
  await page.goto("/proxy/tls")
  const field = page.getByLabel("Domain to scan")
  const port = page.getByLabel("port", { exact: true })
  const button = page.getByRole("button", { name: "Scan", exact: true })
  // No standing explanation under the field (D14): the hint arrives with
  // something to say about what was typed.
  await expect(page.getByText("A name, host:port or URL")).toHaveCount(0)

  await field.fill("imaps://Mail.Example.com/")
  await expect(page.getByText("Scans mail.example.com, port 993")).toBeVisible()
  // An empty port field shows the port the name implies.
  await expect(port).toHaveAttribute("placeholder", "993")
  await port.fill("995")
  await expect(page.getByText("Scans mail.example.com, port 995")).toBeVisible()
  await field.fill("[2001:db8::1]")
  await expect(page.getByText("Scans 2001:db8::1, port 995")).toBeVisible()

  await field.fill("mail.example.com:993")
  await expect(page.getByText(/^Scans /)).toHaveCount(0)
  await button.click()
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "the address says port 993 and the port field says 995" }),
  ).toBeVisible()
  await expect(port).toHaveAttribute("aria-invalid", "true")
  await port.fill("0")
  await button.click()
  await expect(
    page.getByRole("alert").filter({ hasText: "port 0 is outside 1–65535" }),
  ).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.waitForLoadState("networkidle")
  expect(seen).toHaveLength(0)

  // Mended, it scans what the hint said.
  await port.fill("")
  await button.click()
  await expect.poll(() => seen.length).toBe(1)
  expect(seen[0].searchParams.get("domain")).toBe("mail.example.com")
  expect(seen[0].searchParams.get("port")).toBe("993")
  await expect(field).toHaveValue("mail.example.com:993")
  await expect(port).toHaveValue("")

  // So the next address typed is not outvoted by the port just scanned.
  await field.fill("imaps://mail.example.com")
  await expect(page.getByText("Scans mail.example.com, port 993")).toBeVisible()
})

/** Scans that wait for the test to answer them; each request is kept with how it ended. */
async function heldScans(page: Page) {
  const held: {
    request: Request
    url: URL
    answer: (report: object) => Promise<void>
    aborted: boolean
  }[] = []
  page.on("requestfailed", (request) => {
    const entry = held.find((item) => item.request === request)
    if (entry && /abort/i.test(request.failure()?.errorText ?? "")) entry.aborted = true
  })
  await page.route("**/api/v1/certificates/scan**", (route) => {
    return new Promise<void>((resolve) => {
      held.push({
        request: route.request(),
        url: new URL(route.request().url()),
        aborted: false,
        answer: async (report) => {
          await json(route, report).catch(() => {})
          resolve()
        },
      })
    })
  })
  return held
}

test("Cancel stops a scan in flight, with a clock until then", async ({ page }) => {
  const start = Date.now()
  await page.clock.setFixedTime(new Date(start))
  await mockProxy(page, { included: true })
  const held = await heldScans(page)
  await page.goto("/proxy/tls?domain=slow.example.com")
  const progress = page.getByText(/Handshaking, probing each TLS version/)
  await expect(progress).toBeVisible()
  await expect(page.getByRole("heading", { name: "slow.example.com" })).toBeVisible()
  // The clock moves.
  await expect(progress.locator(".numeric")).toHaveText("0s")
  await page.clock.setFixedTime(new Date(start + 9000))
  await expect(progress.locator(".numeric")).toHaveText("9s")
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(progress).toHaveCount(0)
  await expect(
    page.getByText(/^The scan was cancelled after 9s\. Scan to run it again\.$/),
  ).toBeVisible()
  await expect(page.getByRole("group", { name: "Suggested sites" })).toHaveCount(0)
  await expect.poll(() => held[0]?.aborted).toBe(true)
  const button = page.getByRole("button", { name: "Scan", exact: true })
  await expect(button).toBeEnabled()

  // Scan asks again, and its answer is the report.
  await button.click()
  await expect(progress).toBeVisible()
  await expect.poll(() => held.length).toBe(2)
  await expect(page.getByText(/cancelled after/)).toHaveCount(0)
  await expect(progress.locator(".numeric")).toHaveText("0s")
  await held[1].answer({ ...scan, domain: "slow.example.com", summary: "The answer after all" })
  await expect(page.getByText("The answer after all")).toBeVisible()
  await expect(progress).toHaveCount(0)
})

test("Cancelling a scan asked for again keeps the report it was asked over", async ({ page }) => {
  await mockProxy(page, { included: true })
  const held = await heldScans(page)
  await page.goto("/proxy/tls?domain=app.example.com")
  await expect.poll(() => held.length).toBe(1)
  await held[0].answer({ ...scan, summary: "The first answer" })
  await expect(page.getByText("The first answer")).toBeVisible()

  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect.poll(() => held.length).toBe(2)
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(
    page.getByText(
      /^The new scan was cancelled after \d+s\. The report below is the one from before\.$/,
    ),
  ).toBeVisible()
  await expect(page.getByText("The first answer")).toBeVisible()
  await expect(page.getByText(/Handshaking, probing each TLS version/)).toHaveCount(0)
  await expect.poll(() => held[1].aborted).toBe(true)
  await expect(page.getByRole("button", { name: "Scan", exact: true })).toBeEnabled()
})

test("Back after a cancelled scan and its answer is a page with nothing scanning", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const held = await heldScans(page)
  await page.goto("/proxy/tls")
  const field = page.getByLabel("Domain to scan")
  const button = page.getByRole("button", { name: "Scan", exact: true })
  const progress = page.getByText(/Handshaking, probing each TLS version/)
  await field.fill("slow.example.com")
  await button.click()
  await expect(page).toHaveURL(/\/proxy\/tls\?domain=slow\.example\.com$/)
  await expect.poll(() => held.length).toBe(1)
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(page.getByText(/^The scan was cancelled after/)).toBeVisible()
  await button.click()
  await expect.poll(() => held.length).toBe(2)
  await held[1].answer({ ...scan, domain: "slow.example.com", summary: "The answer after all" })
  await expect(page.getByText("The answer after all")).toBeVisible()

  // The scan asked with nothing on screen ended with its answer, so a page
  // with nothing on screen is not taken for it.
  await page.goBack()
  await expect(page).toHaveURL(/\/proxy\/tls$/)
  await expect(page.getByRole("group", { name: "Suggested sites" })).toBeVisible()
  await expect(progress).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0)
  await expect(field).toHaveValue("")
  await field.fill("app.example.com")
  await expect(button).toBeEnabled()
  expect(held).toHaveLength(2)
})

/**
 * Resolves once every animation that ends has ended, so a box read next is
 * where the element rests rather than a frame of the page's entrance rise.
 * Endless ones (a pulsing dot) are left running; a cancelled one counts as done.
 */
async function settled(page: Page) {
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
        .map((animation) => animation.finished),
    ),
  )
}

/** Fails when the text around `locator` runs past its own line or off the viewport. */
async function expectWrapped(locator: Locator) {
  const box = await locator.evaluate((element) => {
    const line = element.closest("p") ?? element
    return {
      overflow: line.scrollWidth - line.clientWidth,
      right: line.getBoundingClientRect().right,
      viewport: window.innerWidth,
    }
  })
  expect(box.overflow).toBeLessThanOrEqual(0)
  expect(box.right).toBeLessThanOrEqual(box.viewport)
}

test("a long name in the hint or the refusal wraps under the field", async ({ page }) => {
  await mockProxy(page, { included: true })
  const seen = await scans(page)
  // 251 characters, a valid name; and a pasted URL whose host is too long.
  const long = ["b", "c", "d", "e"].map((letter) => letter.repeat(60)).join(".") + ".example"
  const bad = `${"a".repeat(300)}.example`
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/proxy/tls")
    const field = page.getByLabel("Domain to scan")
    const form = page.locator("form").filter({ has: field })
    await expect(field).toBeVisible()
    await settled(page)
    const before = await form.boundingBox()

    await field.fill(long)
    const hint = page.getByText(`Scans ${long}, port 443`)
    await expect(hint).toBeVisible()
    await expectWrapped(hint)

    await field.fill(`https://${bad}/login?next=/account/settings&tab=billing`)
    await page.getByRole("button", { name: "Scan", exact: true }).click()
    // The refusal quotes the host alone, not the path and query pasted with it.
    const alert = page.getByRole("alert").filter({ hasText: "is not a domain name" })
    await expect(alert).toHaveText(`"${bad}" is not a domain name`)
    await expectWrapped(alert)
    // The form stays where it was, as wide as its field.
    await settled(page)
    const after = await form.boundingBox()
    expect({ x: after?.x, y: after?.y, width: after?.width }).toEqual({
      x: before?.x,
      y: before?.y,
      width: before?.width,
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
  }
  expect(seen).toHaveLength(0)

  await page.setViewportSize({ width: 390, height: 900 })
  await page.goto("/proxy/certificates?tab=watched")
  await page.getByLabel("Domain to watch").fill(`https://${bad}/`)
  await page.getByRole("button", { name: "Watch", exact: true }).click()
  const refusal = page.getByRole("alert").filter({ hasText: "is not a domain name" })
  await expect(refusal).toHaveText(`"${bad}" is not a domain name`)
  await expectWrapped(refusal)
})

test("the field offers recent scans and the names this server knows", async ({ page }) => {
  await mockShowcase(page)
  await scans(page)
  const lists: URL[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (/\/api\/v1\/(proxy\/vhosts|certificates\/|certificates\/watched)$/.test(url.pathname))
      lists.push(url)
  })
  await page.goto("/proxy/tls?domain=app.example.com")
  await expect(page.getByRole("heading", { name: "app.example.com" })).toBeVisible()
  await page.waitForLoadState("networkidle")
  // The shared proxy navigation already reads sites and certificates; the
  // watch list is fetched only when the field is used.
  expect(lists.some((url) => url.pathname.endsWith("/certificates/watched"))).toBe(false)

  const field = page.getByLabel("Domain to scan")
  await expect(field).toHaveAttribute("list", "tls-targets")
  await field.focus()
  const options = page.locator("#tls-targets option")
  await expect.poll(() => options.count()).toBeGreaterThan(3)
  const offered = await options.evaluateAll((items) =>
    items.map(
      (item) => `${(item as HTMLOptionElement).value} | ${(item as HTMLOptionElement).label}`,
    ),
  )
  expect(offered).toEqual([
    "app.example.com | Scanned recently",
    "legacy.example.com | Site legacy.example.com",
    "shop.example.com | Site just-dashboard-shop",
    "mail.example.com:993 | Watched",
    "old.example.com | Certificate",
  ])
  // The watch list is read as stored; offering a name sends no handshake.
  const watched = lists.find((url) => url.pathname.endsWith("/certificates/watched"))
  expect(watched?.searchParams.get("check")).toBe("false")
})

test("a read-only account is offered nothing and scans nothing", async ({ page }) => {
  await mockShowcase(page)
  await page.route("**/api/v1/auth/session", (route) => json(route, readOnly))
  const seen = await scans(page)
  await page.goto("/proxy/tls?domain=app.example.com")
  await expect(page.getByText("Scanning needs an administrator")).toBeVisible()
  const field = page.getByLabel("Domain to scan")
  await expect(field).not.toHaveAttribute("list", /.*/)
  await expect(page.locator("#tls-targets")).toHaveCount(0)
  await page.waitForLoadState("networkidle")
  expect(seen).toHaveLength(0)
})

test("a pasted URL scans its host, and what is not an address is refused before sending", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const seen = await scans(page)
  await page.goto("/proxy/tls")
  await expect(page.getByRole("group", { name: "Suggested sites" })).toBeVisible()

  const field = page.getByLabel("Domain to scan")
  await field.fill("https://App.Example.com/login?next=/")
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect.poll(() => seen.length).toBe(1)
  expect(seen[0].searchParams.get("domain")).toBe("app.example.com")
  expect(seen[0].searchParams.get("port")).toBe("443")
  await expect(field).toHaveValue("app.example.com")

  await field.fill("exa mple.com")
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect(page.getByRole("alert").filter({ hasText: "is not a domain name" })).toBeVisible()
  await expect(field).toHaveAttribute("aria-invalid", "true")
  await field.fill("mail.example.com:99999")
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect(page.getByRole("alert").filter({ hasText: "outside 1–65535" })).toBeVisible()
  expect(seen).toHaveLength(1)
  // Typing again clears the complaint.
  await field.fill("mail.example.com")
  await expect(page.getByText("outside 1–65535")).toHaveCount(0)
  await expect(field).not.toHaveAttribute("aria-invalid", "true")
})

test("a link that is not an address is shown with its reason and nothing is scanned", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const seen = await scans(page)
  await page.goto("/proxy/tls?domain=user%40app.example.com")
  await expect(page.getByLabel("Domain to scan")).toHaveValue("user@app.example.com")
  await expect(page.getByRole("alert").filter({ hasText: "user name" })).toBeVisible()
  await page.waitForLoadState("networkidle")
  expect(seen).toHaveLength(0)
})

test("a failed scan request shows its error and not the empty state", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/certificates/scan**", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "internal", message: "internal error" } }),
    }),
  )
  await page.goto("/proxy/tls?domain=app.example.com")
  await expect(page.getByText("internal error")).toBeVisible()
  await expect(page.getByRole("group", { name: "Suggested sites" })).toHaveCount(0)
})

test("a version the server refuses reads as refused, in the server's words", async ({ page }) => {
  await mockProxy(page, { included: true })
  await scans(page, () => ({
    ...scan,
    protocols: [
      {
        name: "TLS 1.0",
        status: "refused",
        detail: "The server answered: protocol version not supported.",
      },
      {
        name: "TLS 1.1",
        status: "refused",
        detail: "The server answered: protocol version not supported.",
      },
      { name: "TLS 1.2", status: "offered" },
      { name: "TLS 1.3", status: "unknown", detail: "The server did not answer in time." },
    ],
  }))
  await page.goto("/proxy/tls?domain=app.example.com")
  const protocols = page.locator("li").filter({ hasText: /^TLS 1\.[0-3]/ })
  await expect(protocols).toHaveCount(4)
  await expect(protocols.filter({ hasText: "TLS 1.0" })).toContainText("refused")
  await expect(protocols.filter({ hasText: "TLS 1.0" })).toContainText(
    "The server answered: protocol version not supported.",
  )
  await expect(protocols.filter({ hasText: "TLS 1.3" })).toContainText(
    "The server did not answer in time.",
  )
  // What "refused" and "unknown" mean is the title's tip, not a paragraph under the list.
  await expect(page.getByRole("button", { name: "How each version is asked" })).toBeVisible()
})

test("a service that is not a website is not graded on HTTP headers", async ({ page }) => {
  await mockProxy(page, { included: true })
  const mail = {
    ...scan,
    domain: "mail.example.com",
    port: 993,
    preload: undefined,
    findings: [],
    http: {
      service: "other",
      serviceName: "IMAP",
      statusCode: 0,
      plainRedirects: false,
      redirectChain: [],
      headers: [],
    },
  }
  let answer: object = mail
  await scans(page, () => answer)
  await page.goto("/proxy/tls?domain=mail.example.com%3A993")
  const https = page.locator("li").filter({ hasText: /^HTTPS/ })
  await expect(https.getByText("not an HTTP service")).toBeVisible()
  await expect(
    https.getByText("Port 993 is registered to IMAP, so no web request was sent."),
  ).toBeVisible()
  await expect(page.getByText("no Strict-Transport-Security header")).toHaveCount(0)
  await expect(page.getByText("Plain HTTP", { exact: true })).toHaveCount(0)
  await expect(page.getByText("HSTS is not set")).toHaveCount(0)
  await expect(page.getByText("HSTS preload")).toHaveCount(0)
  // No finding is no claim about headers that were never asked for.
  await expect(page.getByText("Trusted chain and current protocols", { exact: true })).toBeVisible()
  await expect(page.getByText(/headers that matter/)).toHaveCount(0)

  // On a port of its own, the service's greeting is what says it is not a website.
  answer = {
    ...mail,
    port: 10993,
    http: {
      ...mail.http,
      serviceName: undefined,
      banner: "* OK [CAPABILITY IMAP4rev1] Dovecot ready.",
    },
  }
  await page.getByLabel("Domain to scan").fill("mail.example.com:10993")
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect(page.getByText("Answered: * OK [CAPABILITY IMAP4rev1] Dovecot ready.")).toBeVisible()
  await expect(page.getByText("not an HTTP service")).toBeVisible()
  await expect(page.getByText("no HTTP answer")).toHaveCount(0)

  // No answer at all could be a failing website or a quiet service, and says so.
  answer = {
    ...mail,
    port: 10994,
    findings: [
      {
        id: "http.https-error",
        level: "notice",
        title: "HTTPS did not answer an HTTP request",
        detail: "the server closed the connection without an HTTP response",
      },
    ],
    http: {
      ...mail.http,
      service: "unknown",
      serviceName: undefined,
      httpsError: "the server closed the connection without an HTTP response",
    },
  }
  await page.getByLabel("Domain to scan").fill("mail.example.com:10994")
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect(page.getByText("no HTTP answer")).toBeVisible()
  await expect(page.getByText("Only TLS was checked.", { exact: false })).toBeVisible()
  await expect(page.getByText("not an HTTP service")).toHaveCount(0)
})

test("a redirect through another host is drawn hop by hop and counts", async ({ page }) => {
  await mockProxy(page, { included: true })
  await scans(page, () => ({
    ...scan,
    http: {
      ...scan.http,
      plainRedirects: true,
      plainStatus: 301,
      plainLocation: "http://www.app.example.com/",
      redirectVerdict: "other-host",
      redirectChain: [
        { url: "http://app.example.com/", status: 301, location: "http://www.app.example.com/" },
        {
          url: "http://www.app.example.com/",
          status: 301,
          location: "https://www.app.example.com/",
        },
      ],
    },
  }))
  await page.goto("/proxy/tls?domain=app.example.com")
  const plain = page.locator("li").filter({ hasText: /^Plain HTTP/ })
  // HTTPS is reached, on another host, which the verdict names.
  await expect(plain.getByText("reaches HTTPS on www.app.example.com in 2 hops")).toBeVisible()
  await expect(
    plain.getByText("http://app.example.com/ 301 → http://www.app.example.com/"),
  ).toBeVisible()
  await expect(
    plain.getByText("http://www.app.example.com/ 301 → https://www.app.example.com/"),
  ).toBeVisible()
  await expect(page.getByText(/without redirecting/)).toHaveCount(0)
})

test("a closed port 80 is named for what happened", async ({ page }) => {
  await mockProxy(page, { included: true })
  await scans(page, () => ({
    ...scan,
    http: {
      ...scan.http,
      plainRedirects: false,
      plainStatus: undefined,
      plainLocation: undefined,
      plainError: "dial tcp 203.0.113.4:80: i/o timeout",
      plainErrorKind: "timeout",
      redirectChain: [],
      redirectVerdict: undefined,
    },
  }))
  await page.goto("/proxy/tls?domain=app.example.com")
  const plain = page.locator("li").filter({ hasText: /^Plain HTTP/ })
  await expect(plain.getByText("port 80 did not answer in time")).toBeVisible()
  await expect(plain.getByText("dial tcp 203.0.113.4:80: i/o timeout")).toBeVisible()
  await expect(page.getByText("refused connection")).toHaveCount(0)
})

test("the serial is hex and OCSP is only asked of a certificate that names a responder", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const leaf: { ocspServers?: string[] } = {}
  await scans(page, () => ({ ...scan, ...leaf }))
  await page.goto("/proxy/tls?domain=app.example.com")
  await expect(page.locator('dt:has-text("Serial") + dd').first()).toHaveText(
    "04:D3:51:AA:12:FE:90:81",
  )
  await expect(page.locator('dt:has-text("OCSP stapled") + dd').first()).toHaveText(
    "not applicable, the certificate names no OCSP responder",
  )

  leaf.ocspServers = ["http://ocsp.example.test"]
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect(page.locator('dt:has-text("OCSP stapled") + dd').first()).toHaveText("no")
})

test("watching takes what is pasted and keeps each port", async ({ page }) => {
  await mockProxy(page, { included: true })
  const posted: unknown[] = []
  await page.route("**/api/v1/certificates/watched", async (route) => {
    const request: Request = route.request()
    if (request.method() === "POST") {
      posted.push(request.postDataJSON())
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ id: posted.length, ...request.postDataJSON(), createdAt: now }),
      })
    }
    return json(route, [])
  })
  await page.goto("/proxy/certificates?tab=watched")
  const field = page.getByLabel("Domain to watch")
  const watch = page.getByRole("button", { name: "Watch", exact: true })

  await field.fill("https://mail.example.com/webmail")
  await watch.click()
  await expect.poll(() => posted.length).toBe(1)
  await expect(field).toHaveValue("")
  await field.fill("mail.example.com:993")
  await watch.click()
  await expect.poll(() => posted.length).toBe(2)
  await field.fill("[2001:db8::1]:8443")
  await watch.click()
  await expect.poll(() => posted.length).toBe(3)
  expect(posted).toEqual([
    { domain: "mail.example.com", port: 443 },
    { domain: "mail.example.com", port: 993 },
    { domain: "2001:db8::1", port: 8443 },
  ])

  await field.fill("exa mple.com")
  await watch.click()
  await expect(page.getByRole("alert").filter({ hasText: "is not a domain name" })).toBeVisible()
  expect(posted).toHaveLength(3)
})

test("a read-only account reads the last check and cannot ask for another", async ({ page }) => {
  await mockShowcase(page)
  await page.route("**/api/v1/auth/session", (route) => json(route, readOnly))
  const lists: URL[] = []
  await page.route("**/api/v1/certificates/watched", (route) => {
    lists.push(new URL(route.request().url()))
    return json(route, [
      {
        id: 1,
        domain: "mail.example.com",
        port: 993,
        checkedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
        certificate: certs[0],
      },
      { id: 2, domain: "new.example.com", port: 443 },
    ])
  })
  await page.goto("/proxy/certificates?tab=watched")
  const watched = page.getByRole("list", { name: "Watched domains" })
  await expect(watched.getByText(/checked 3m( \d+s)? ago/)).toBeVisible()
  await expect(watched.getByText("waiting for its first check")).toBeVisible()
  await expect(page.getByRole("button", { name: "Re-check now" })).toHaveCount(0)
  await expect(page.getByLabel("Domain to watch")).toHaveCount(0)
  await expect(page.getByText("checked by the server every 5 minutes")).toBeVisible()
  expect(lists.length).toBeGreaterThan(0)
})

test("a network probe on the watch list reads its connection, not a certificate", async ({
  page,
}) => {
  await mockShowcase(page)
  await page.route("**/api/v1/certificates/watched", (route) =>
    json(route, [
      {
        id: 5,
        domain: "db.example.com",
        port: 5432,
        kind: "tcp",
        checkedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
        probe: { ok: true, state: "connected", ms: 4, address: "10.0.0.5:5432" },
      },
    ]),
  )
  await page.route("**/api/v1/certificates/watched/5/history", (route) =>
    json(route, [
      { checkedAt: new Date(Date.now() - 12 * 60_000).toISOString(), ms: 18 },
      { checkedAt: new Date(Date.now() - 7 * 60_000).toISOString(), error: "timeout", ms: 5000 },
      { checkedAt: new Date(Date.now() - 2 * 60_000).toISOString(), ms: 4 },
    ]),
  )
  await page.goto("/proxy/certificates?tab=watched")
  const watched = page.getByRole("list", { name: "Watched domains" })
  const row = watched.locator("[data-slot='choice-row']").filter({ hasText: "db.example.com" })
  await expect(row).toContainText("Network probe: connects over TCP to 10.0.0.5:5432")
  await expect(row).toContainText("connects in 4 ms")
  await expect(row).toContainText("recent peak 18 ms")
  await expect(row).toContainText("1 failed check")
  await expect(row.locator("svg[role=img]")).toHaveCount(0)
  await row.getByRole("button", { name: "More actions for db.example.com:5432" }).click()
  await expect(page.getByRole("menuitem", { name: "TLS report" })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Stop watching" })).toBeVisible()
})

test("a scan asked for again says it is scanning until the answer replaces the report", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  let answered = 0
  let release: () => void = () => {}
  await page.route("**/api/v1/certificates/scan**", async (route) => {
    if (answered > 0) await new Promise<void>((resolve) => (release = resolve))
    answered++
    return json(route, {
      ...scan,
      summary: answered === 1 ? "The first answer" : "The second answer",
    })
  })
  await page.goto("/proxy/tls?domain=app.example.com")
  const button = page.getByRole("button", { name: "Scan", exact: true })
  await expect(page.getByText("The first answer")).toBeVisible()
  await expect(button).not.toHaveAttribute("aria-busy", "true")

  // The field already holds the target, so this is the same report again.
  await button.click()
  await expect(button).toHaveAttribute("aria-busy", "true")
  await expect(button).toBeDisabled()
  await expect(page.getByText(/Handshaking, probing each TLS version/)).toBeVisible()
  release()
  await expect(button).not.toHaveAttribute("aria-busy", "true")
  await expect(page.getByText(/Handshaking, probing each TLS version/)).toHaveCount(0)
  await expect(page.getByText("The second answer")).toBeVisible()
  expect(answered).toBe(2)
})

test("a scan asked for again that fails shows the error, not a spinner", async ({ page }) => {
  await mockProxy(page, { included: true })
  let calls = 0
  await page.route("**/api/v1/certificates/scan**", (route) => {
    calls++
    if (calls === 1) return json(route, scan)
    return route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "upstream", message: "the scan could not run" } }),
    })
  })
  await page.goto("/proxy/tls?domain=app.example.com")
  await expect(page.getByRole("heading", { name: "app.example.com" })).toBeVisible()
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect(page.getByText("the scan could not run")).toBeVisible()
  await expect(page.getByText(/Handshaking, probing each TLS version/)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Scan", exact: true })).toBeEnabled()
})

test("a redirect into this machine reads as not followed, not as broken", async ({ page }) => {
  await mockProxy(page, { included: true })
  await scans(page, () => ({
    ...scan,
    http: {
      ...scan.http,
      plainRedirects: false,
      plainStatus: 301,
      plainLocation: "http://127.0.0.1:8080/admin",
      redirectVerdict: "internal",
      redirectChain: [
        { url: "http://app.example.com/", status: 301, location: "http://127.0.0.1:8080/admin" },
        { url: "http://127.0.0.1:8080/admin", internal: true },
      ],
    },
  }))
  await page.goto("/proxy/tls?domain=app.example.com")
  const plain = page.locator("li").filter({ hasText: /^Plain HTTP/ })
  await expect(plain.getByText("not followed to an internal address")).toBeVisible()
  await expect(
    plain.getByText(
      "http://127.0.0.1:8080/admin not requested, on this machine or its private network",
    ),
  ).toBeVisible()
  await expect(page.getByText("a redirect leads nowhere")).toHaveCount(0)
  await expect(page.getByText("did not answer")).toHaveCount(0)
})

/** A watch list whose GETs are counted, and whose second answer can be held. */
async function watchList(page: Page, rows: object[]) {
  const lists: number[] = []
  const hold: { release?: () => void; next: boolean } = { next: false }
  await page.route("**/api/v1/certificates/watched", async (route) => {
    lists.push(Date.now())
    if (hold.next) {
      hold.next = false
      await new Promise<void>((resolve) => (hold.release = resolve))
    }
    return json(route, rows)
  })
  return { lists, hold }
}

/** A watched mail server checked three minutes before the test that asks for it. */
const mailRow = () => ({
  id: 1,
  domain: "mail.example.com",
  port: 993,
  checkedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
  certificate: certs[0],
})

test("re-checking the watch list says so until the new checks arrive", async ({ page }) => {
  await mockShowcase(page)
  const { lists } = await watchList(page, [mailRow()])
  let release: () => void = () => {}
  const checks: string[] = []
  await page.route("**/api/v1/certificates/watched/check", async (route) => {
    checks.push(route.request().method())
    await new Promise<void>((resolve) => (release = resolve))
    return json(route, [mailRow()])
  })
  await page.goto("/proxy/certificates?tab=watched")
  const recheck = page.getByRole("button", { name: "Re-check now" })
  await expect(recheck).toBeVisible()
  const loaded = lists.length
  await recheck.click()
  const busy = page.getByRole("button", { name: "Re-checking…" })
  await expect(busy).toHaveAttribute("aria-busy", "true")
  await expect(busy).toBeDisabled()
  await expect.poll(() => checks).toEqual(["POST"])
  release()
  await expect(page.getByRole("button", { name: "Re-check now" })).toBeEnabled()
  await expect(busy).toHaveCount(0)
  // The list is read again once the checks are stored.
  await expect.poll(() => lists.length).toBe(loaded + 1)
})

test("stopping a watch says what happened, and a failure keeps the row", async ({ page }) => {
  await mockShowcase(page)
  const { lists } = await watchList(page, [
    mailRow(),
    { ...mailRow(), id: 2, domain: "gone.example.com", port: 443 },
    { ...mailRow(), id: 3, domain: "stuck.example.com", port: 443 },
  ])
  const deleted: string[] = []
  await page.route("**/api/v1/certificates/watched/*", (route) => {
    const id = route.request().url().split("/").pop() ?? ""
    deleted.push(id)
    if (id === "1") return route.fulfill({ status: 204 })
    if (id === "2")
      return route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "not_found", message: "not found" } }),
      })
    return route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "internal", message: "database is locked" } }),
    })
  })
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await page.goto("/proxy/certificates?tab=watched")
  const list = page.getByRole("list", { name: "Watched domains" })
  await expect(list.getByRole("listitem")).toHaveCount(3)
  const loaded = lists.length

  const stop = async (label: string) => {
    await expect(page.getByRole("menu")).toHaveCount(0)
    await page.getByRole("button", { name: `More actions for ${label}` }).click()
    await page.getByRole("menuitem", { name: "Stop watching" }).click()
  }

  await stop("mail.example.com:993")
  await expect(
    page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "mail.example.com:993 is no longer watched" }),
  ).toBeVisible()
  await expect(list.getByRole("listitem")).toHaveCount(2)

  await stop("gone.example.com")
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "gone.example.com was already removed" }),
  ).toBeVisible()
  await expect(list.getByRole("listitem")).toHaveCount(1)

  await stop("stuck.example.com")
  await expect(
    page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "Could not stop watching stuck.example.com" }),
  ).toBeVisible()
  await expect(list.getByRole("listitem")).toHaveCount(1)
  await expect(list.getByText("stuck.example.com")).toBeVisible()

  expect(deleted).toEqual(["1", "2", "3"])
  // A removal does not fetch the list again: for an administrator that is a
  // handshake with every other endpoint.
  expect(lists.length).toBe(loaded)
  expect(errors).toEqual([])
})

test("on a phone every watched row keeps how old its check is in full", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockShowcase(page)
  await page.route("**/api/v1/auth/session", (route) => json(route, readOnly))
  await watchList(page, [
    {
      ...mailRow(),
      certificate: { ...certs[0], issuer: "A Rather Long Issuing Authority Name R11" },
    },
  ])
  await page.route("**/api/v1/certificates/watched/1/history", (route) =>
    json(route, [
      { checkedAt: new Date(Date.now() - 8 * 60_000).toISOString(), daysLeft: 30 },
      { checkedAt: new Date(Date.now() - 3 * 60_000).toISOString(), daysLeft: 29 },
    ]),
  )
  await page.goto("/proxy/certificates?tab=watched")
  const watched = page.getByRole("list", { name: "Watched domains" })
  await expect(watched.getByText("30 to 29 days left")).toBeVisible()
  const age = watched.getByText(/^checked 3m( \d+s)? ago$/)
  await expect(age).toBeVisible()
  expect(await age.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect(await age.evaluate((el) => getComputedStyle(el).textOverflow)).not.toBe("ellipsis")
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test("a new watch shows its row waiting for the server's first check", async ({ page }) => {
  await mockShowcase(page)
  const rows: object[] = []
  const posted: unknown[] = []
  let lists = 0
  await page.route("**/api/v1/certificates/watched", async (route) => {
    const request = route.request()
    if (request.method() === "POST") {
      posted.push(request.postDataJSON())
      const existing = rows.length > 0
      const row = { id: 7, ...request.postDataJSON(), createdAt: now }
      if (!existing) rows.push(row)
      return route.fulfill({
        status: existing ? 200 : 201,
        contentType: "application/json",
        body: JSON.stringify(row),
      })
    }
    lists++
    return json(route, rows)
  })
  await page.goto("/proxy/certificates?tab=watched")
  await expect(page.getByText("Nothing watched yet.", { exact: false })).toBeVisible()
  const field = page.getByLabel("Domain to watch")
  const watch = page.getByRole("button", { name: "Watch", exact: true })
  const list = page.getByRole("list", { name: "Watched domains" })

  await field.fill("new.example.com")
  await watch.click()
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "Watching new.example.com" }),
  ).toBeVisible()
  // Adding sends no handshake: the row waits for the server's schedule.
  const row = list.getByRole("listitem").filter({ hasText: "new.example.com" })
  await expect(row).toContainText("waiting for its first check")
  await expect(page.getByText("1 watched, checked by the server every 5 minutes")).toBeVisible()
  expect(posted).toEqual([{ domain: "new.example.com", port: 443 }])
  const read = lists

  // Watching it again says so and does not read the list for nothing.
  await field.fill("new.example.com")
  await watch.click()
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "new.example.com is already watched" }),
  ).toBeVisible()
  await expect(field).toHaveValue("")
  expect(posted).toHaveLength(2)
  expect(lists).toBe(read)
})

/** A scan that never completed a handshake, stopped at `failure` with `finding`. */
function failedScan(failure: object, finding: object, summary: string) {
  return {
    ...scan,
    reachable: false,
    grade: "F",
    summary,
    error: "the Go error",
    certificate: undefined,
    protocols: [],
    chain: [],
    http: undefined,
    preload: undefined,
    failure,
    findings: [{ level: "critical", ...finding }],
  }
}

const here = {
  domain: "app.example.com",
  addresses: ["203.0.113.4"],
  hostAddresses: ["203.0.113.4"],
  hostAddressesKnown: true,
  pointsHere: true,
  behindProxy: false,
  summary: "",
}

const refusedHandshake = failedScan(
  {
    stage: "handshake",
    reason: "alert",
    alert: "unrecognized name",
    address: "203.0.113.4:443",
    where: "here",
    dns: here,
  },
  {
    id: "tls.refused",
    title: "The server refused the handshake",
    detail:
      "It answered unrecognized name, both to the handshake a current client makes and to one offering every version and cipher suite this check has.",
    advice: "Something on port 443 speaks TLS and will not finish a handshake for app.example.com.",
  },
  "The server on app.example.com:443 refused the handshake.",
)

const refusedConnection = failedScan(
  { stage: "connect", reason: "refused", address: "203.0.113.4:443", where: "here", dns: here },
  {
    id: "tcp.refused",
    title: "Nothing is listening on port 443",
    detail: "203.0.113.4:443 refused the connection.",
    advice:
      "That is this server. Nothing here accepts connections on port 443. Check that the proxy has a site listening on 443 and that it is running.",
  },
  "203.0.113.4:443 refused the connection.",
)

/**
 * A failed scan as it reads: the target's grade on its identity line, then
 * each step of the picture after this server, as label → value.
 */
async function tiles(page: Page) {
  const out: Record<string, string> = {}
  const identity = page.locator("[data-slot='host-identity']")
  const heading = (await identity.getByRole("heading").textContent()) ?? ""
  out[heading] = ((await identity.locator("[data-slot='grade']").textContent()) ?? "").replace(
    /^grade /,
    "",
  )
  for (const node of await page.locator("[data-slot='chain-node']").all()) {
    const label = (await node.locator(".eyebrow").textContent()) ?? ""
    if (label === "Visitor") continue
    out[label] = (await node.locator("[data-slot='chain-title']").textContent()) ?? ""
  }
  return out
}

test("a server that refused the handshake is not said to be silent", async ({ page }) => {
  await mockProxy(page, { included: true })
  let answer: object = refusedHandshake
  await scans(page, () => answer)
  await page.goto("/proxy/tls?domain=app.example.com")
  await expect(page.getByText("The server refused the handshake")).toBeVisible()
  await expect(page.getByText("It answered unrecognized name", { exact: false })).toBeVisible()
  await expect(page.getByText("will not finish a handshake for app.example.com")).toBeVisible()
  expect(await tiles(page)).toEqual({
    "app.example.com": "F",
    Name: "resolves",
    "Port 443": "open",
    Handshake: "refused",
  })
  await expect(page.getByText("unrecognized name", { exact: true })).toBeVisible()
  await expect(page.getByText(/Nothing is listening/)).toHaveCount(0)

  answer = refusedConnection
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect(page.getByText("Nothing is listening on port 443")).toBeVisible()
  expect(await tiles(page)).toEqual({
    "app.example.com": "F",
    Name: "resolves",
    "Port 443": "refused",
    Handshake: "—",
  })
  await expect(page.getByText("The server refused the handshake")).toHaveCount(0)
})

test("a server that takes only an older offer is reported with what it took", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await scans(page, () => ({
    ...scan,
    grade: "F",
    summary: "The handshake a current client makes is refused; only an older offer is taken.",
    negotiated: "TLS 1.2",
    cipherSuite: "TLS_RSA_WITH_AES_128_GCM_SHA256",
    legacyOnly: true,
    findings: [
      {
        id: "tls.legacy-only",
        level: "critical",
        title: "The handshake a current client makes is refused",
        detail:
          "The server refused the versions and cipher suites a current client offers, and took TLS 1.2 with TLS_RSA_WITH_AES_128_GCM_SHA256 when older ones were offered as well.",
      },
    ],
  }))
  await page.goto("/proxy/tls?domain=app.example.com")
  await expect(
    page.getByText(
      "The handshake a current client makes is refused; only an older offer is taken.",
    ),
  ).toBeVisible()
  await expect(
    page.getByText("The handshake a current client makes is refused", { exact: true }),
  ).toBeVisible()
  await expect(page.getByText("TLS_RSA_WITH_AES_128_GCM_SHA256").first()).toBeVisible()
  await expect(page.getByText(/Nothing answered/)).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test("a full-length serial wraps inside its panel", async ({ page }) => {
  // Let's Encrypt serials are 18 bytes and the RFC allows 20: one unbroken
  // token of up to 59 characters.
  const serial = Array.from({ length: 20 }, (_, i) => (0x60 + i).toString(16).toUpperCase()).join(
    ":",
  )
  await mockProxy(page, { included: true })
  await scans(page, () => ({ ...scan, serial }))
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await page.goto("/proxy/tls?domain=app.example.com")
    const value = page.locator('dt:has-text("Serial") + dd').first()
    await expect(value).toHaveText(serial)
    expect(await value.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
  }
})

test("a failed scan says where to look next, and only where the fault can be here", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  let answer: object = refusedConnection
  const seen = await scans(page, () => answer)
  await page.goto("/proxy/tls?domain=app.example.com")
  const diagnosis = page.getByText("Nothing is listening on port 443").locator("..").locator("..")
  await expect(diagnosis.getByText("That is this server.", { exact: false })).toBeVisible()
  await expect(diagnosis.getByRole("link", { name: "Listening ports" })).toHaveAttribute(
    "href",
    "/proxy/ports?q=:443",
  )
  await expect(page.getByText("203.0.113.4:443 · this server")).toBeVisible()
  await expect(page.getByRole("group", { name: "Suggested sites" })).toHaveCount(0)

  // Scan again asks the same target once more.
  await diagnosis.getByRole("button", { name: "Scan again" }).click()
  await expect.poll(() => seen.length).toBe(2)
  expect(seen[1].searchParams.get("domain")).toBe("app.example.com")

  // A refusal from another host is not fixed on this server's pages.
  answer = failedScan(
    { stage: "connect", reason: "timeout", address: "198.51.100.7:443", where: "elsewhere" },
    {
      id: "tcp.timeout",
      title: "No answer on port 443",
      detail: "198.51.100.7:443 did not answer the connection within 8 seconds.",
      advice: "198.51.100.7:443 is not this server.",
    },
    "198.51.100.7:443 did not answer the connection.",
  )
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect(page.getByText("No answer on port 443")).toBeVisible()
  await expect(page.getByText("198.51.100.7:443 · not this server")).toBeVisible()
  await expect(page.getByRole("link", { name: "Listening ports" })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Firewall" })).toHaveCount(0)

  // Dropped here, the firewall is the first place to look.
  answer = failedScan(
    { stage: "connect", reason: "timeout", address: "203.0.113.4:443", where: "here", dns: here },
    {
      id: "tcp.timeout",
      title: "No answer on port 443",
      detail: "203.0.113.4:443 did not answer the connection within 8 seconds.",
    },
    "203.0.113.4:443 did not answer the connection.",
  )
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect(page.getByRole("link", { name: "Firewall" })).toHaveAttribute(
    "href",
    "/network/firewall",
  )
  expect((await tiles(page))["Port 443"]).toBe("timed out")
})

test("a name that does not resolve stops at the name", async ({ page }) => {
  await mockProxy(page, { included: true })
  await scans(page, () =>
    failedScan(
      { stage: "dns", reason: "no-such-host" },
      {
        id: "dns.unresolved",
        title: "The name does not resolve",
        detail: "The resolver this server uses has no address for app.example.com.",
        advice:
          "Add an A or AAAA record for app.example.com pointing at the server that should answer.",
      },
      "app.example.com does not resolve.",
    ),
  )
  await page.goto("/proxy/tls?domain=app.example.com")
  await expect(page.getByText("The name does not resolve")).toBeVisible()
  expect(await tiles(page)).toEqual({
    "app.example.com": "F",
    Name: "no record",
    "Port 443": "—",
    Handshake: "—",
  })
  await expect(page.getByText("not reached")).toHaveCount(2)
  await expect(page.getByRole("link", { name: "Listening ports" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Scan again" })).toBeVisible()
})

test("plain HTTP on the TLS port is named, with the listen directive to fix", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await scans(page, () =>
    failedScan(
      {
        stage: "handshake",
        reason: "plain-http",
        answer: "HTTP/",
        address: "203.0.113.4:443",
        where: "here",
        dns: here,
      },
      {
        id: "tls.plain-http",
        title: "Port 443 answers plain HTTP, not TLS",
        detail:
          '203.0.113.4:443 answered the TLS handshake with "HTTP/": an HTTP server without TLS on that port.',
        advice:
          "In nginx a listen directive without ssl serves plain HTTP. Write it as listen 443 ssl; and give the server block a certificate.",
      },
      "203.0.113.4:443 answers plain HTTP, not TLS.",
    ),
  )
  await page.goto("/proxy/tls?domain=app.example.com")
  await expect(page.getByText("Port 443 answers plain HTTP, not TLS")).toBeVisible()
  await expect(page.getByText("listen 443 ssl;", { exact: false })).toBeVisible()
  await expect(page.getByText("answered “HTTP/”")).toBeVisible()
  expect((await tiles(page)).Handshake).toBe("plain HTTP")
  // The link names the domain, so Sites opens on the site that answers it.
  await expect(page.getByRole("link", { name: "Sites" })).toHaveAttribute(
    "href",
    "/proxy/sites?q=app.example.com",
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test("plain HTTP on port 80 is not a fault, and the report sends the scan to 443", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  const seen = await scans(page, (url) =>
    url.searchParams.get("port") === "80"
      ? {
          ...failedScan(
            {
              stage: "handshake",
              reason: "plain-http",
              answer: "HTTP/",
              address: "203.0.113.4:80",
              where: "here",
              dns: here,
            },
            {
              id: "tls.plain-http",
              title: "Port 80 answers plain HTTP, not TLS",
              detail:
                '203.0.113.4:80 answered the TLS handshake with "HTTP/": an HTTP server without TLS on that port.',
              advice:
                "That is this server. Port 80 is HTTP's own port, so a plain HTTP answer there is right: browsers, the redirect to HTTPS and Let's Encrypt's HTTP-01 check all use it, and TLS on it would break them. HTTPS is on 443: scan app.example.com on port 443.",
            },
            "203.0.113.4:80 answers plain HTTP, not TLS.",
          ),
          port: 80,
        }
      : { ...scan, domain: "app.example.com", port: 443 },
  )
  await page.goto("/proxy/tls?domain=app.example.com:80")
  await expect(page.getByText("Port 80 answers plain HTTP, not TLS")).toBeVisible()
  await expect(page.getByText("Port 80 is HTTP's own port", { exact: false })).toBeVisible()
  await expect(page.getByText("listen 80 ssl;", { exact: false })).toHaveCount(0)
  // Nothing on this server is at fault, so no page to fix it on is offered.
  await expect(page.getByRole("link", { name: "Sites" })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Listening ports" })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  await page.getByRole("link", { name: "Scan port 443" }).click()
  await expect(page).toHaveURL(/\/proxy\/tls\?domain=app\.example\.com$/)
  await expect
    .poll(() =>
      seen.map((url) => `${url.searchParams.get("domain")}:${url.searchParams.get("port")}`),
    )
    .toEqual(["app.example.com:80", "app.example.com:443"])
  await expect(page.getByText("Port 80 answers plain HTTP, not TLS")).toHaveCount(0)
})

test("the preload checklist gives every rule, and a subdomain the name to scan", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  let answer: object = scan
  await scans(page, () => answer)
  await page.goto("/proxy/tls?domain=app.example.com")
  const rules = page.getByRole("list", { name: "HSTS preload rules" })
  await expect(rules.locator("li")).toHaveCount(1)
  await expect(rules).toContainText("Not met: A registrable domain")
  await expect(page.getByText("not eligible")).toBeVisible()
  await expect(page.getByRole("link", { name: "Scan example.com" })).toHaveAttribute(
    "href",
    "/proxy/tls?domain=example.com",
  )
  await expect(page.getByRole("link", { name: /hstspreload\.org/ })).toHaveCount(0)

  const rule = (id: string, title: string, passed: boolean, detail: string) => ({
    id,
    title,
    passed,
    detail,
  })
  answer = {
    ...scan,
    domain: "example.com",
    preload: {
      domain: "example.com",
      eligible: false,
      rules: [
        rule("registrable", "A registrable domain", true, "example.com is a registrable domain."),
        rule("certificate", "A valid certificate", true, "The certificate is trusted."),
        rule(
          "redirect",
          "Plain HTTP redirects to HTTPS on the same host first",
          false,
          "http://example.com/ redirects to http://www.example.com/ first. The first redirect has to go to https://example.com.",
        ),
        rule(
          "max-age",
          "max-age of at least a year (31536000)",
          false,
          "max-age is 15552000 seconds (180 days); the list asks for a year.",
        ),
        rule("include-subdomains", "includeSubDomains", true, "Set."),
        rule("preload", "The preload directive", true, "Set."),
        rule("www", "www.example.com serves HTTPS, if it exists", true, "No DNS record."),
      ],
    },
  }
  await page.getByLabel("Domain to scan").fill("example.com")
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect(rules.locator("li")).toHaveCount(7)
  await expect(rules.locator("li").filter({ hasText: "max-age" })).toContainText(
    "Not met: max-age of at least a year (31536000)",
  )
  await expect(rules.getByText("15552000 seconds (180 days)", { exact: false })).toBeVisible()
  await expect(rules.locator("li").filter({ hasText: "includeSubDomains" })).toContainText("Met:")
  await expect(page.getByRole("link", { name: /Scan example\.com/ })).toHaveCount(0)

  answer = {
    ...(answer as typeof scan),
    preload: {
      domain: "example.com",
      eligible: true,
      rules: [rule("registrable", "A registrable domain", true, "example.com is registrable.")],
    },
  }
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect(page.getByText("eligible", { exact: true })).toBeVisible()
  const submit = page.getByRole("link", { name: "Submit at hstspreload.org" })
  await expect(submit).toHaveAttribute("href", "https://hstspreload.org/?domain=example.com")
  await expect(submit).toHaveAttribute("target", "_blank")
})

/**
 * The words in a list drawn across two lines although they would fit on one:
 * prose broken mid-word. A word wider than its line, such as a long URL, may
 * still break, and text only a screen reader reads is left out.
 */
function brokenWords(list: Locator) {
  return list.evaluate((root) => {
    const broken: string[] = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement
      if (!parent || parent.closest(".sr-only")) continue
      const line = parent.getBoundingClientRect().width
      for (const word of (node.textContent ?? "").matchAll(/\S+/g)) {
        const range = document.createRange()
        range.setStart(node, word.index)
        range.setEnd(node, word.index + word[0].length)
        const rects = [...range.getClientRects()].filter((rect) => rect.width > 0)
        const lines = new Set(rects.map((rect) => Math.round(rect.top)))
        const width = rects.reduce((sum, rect) => sum + rect.width, 0)
        if (lines.size > 1 && width <= line) broken.push(word[0])
      }
    }
    return broken
  })
}

test("on a phone the preload checklist wraps its prose between words", async ({ page }) => {
  await mockProxy(page, { included: true })
  let answer: object = scan
  await scans(page, () => answer)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/proxy/tls?domain=app.example.com")
  const rules = page.getByRole("list", { name: "HSTS preload rules" })
  await expect(rules).toContainText("which preloads every name under it")
  expect(await brokenWords(rules)).toEqual([])

  const long =
    "https://www.example.com/a/very/long/path/that/cannot/fit/on/one/line/of/a/phone/screen"
  answer = {
    ...scan,
    domain: "example.com",
    preload: {
      domain: "example.com",
      eligible: false,
      rules: [
        {
          id: "redirect",
          title: "Plain HTTP redirects to HTTPS on the same host first",
          passed: false,
          detail: `http://example.com/ redirects to ${long} first. The first redirect has to go to https://example.com, on the same host, before anywhere else.`,
        },
      ],
    },
  }
  await page.getByLabel("Domain to scan").fill("example.com")
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect(rules).toContainText("before anywhere else")
  expect(await brokenWords(rules)).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test("the live certificate gives its term, where it came from and its pin", async ({ page }) => {
  await mockProxy(page, { included: true })
  let answer: object = scan
  await scans(page, () => answer)
  await page.goto("/proxy/tls?domain=app.example.com")
  const detail = (label: string) => page.locator(`dt:has-text("${label}") + dd`).first()
  await expect(detail("Valid from")).not.toHaveText("—")
  await expect(detail("Lifetime")).toHaveText("90 days, renewal due in the last 30 days")
  await expect(detail("CRL")).toHaveText("http://r11.c.lencr.org/12.crl")
  await expect(detail("SPKI pin")).toHaveText("C5+lpZ7tcVwmwQIMcRtPbsQtWLABXhQzejna0wHFr8M=")
  await expect(page.locator('dt:text-is("OCSP")')).toHaveCount(0)
  // The certificate's days are on the chain's leaf, in its verdict's colour,
  // with its term as a meter at the line's end.
  const certificate = page
    .locator("[data-slot='chain-node']")
    .filter({ has: page.locator(".eyebrow", { hasText: /^Certificate$/ }) })
  await expect(certificate).toContainText("44 days left")
  await expect(certificate).toHaveAttribute("data-tone", "success")
  await expect(certificate.getByRole("meter")).toHaveCount(1)

  // A six-day certificate on its last day reads in hours, amber as the
  // Certificates page draws a certificate due for renewal.
  // The report reads the term at scan time, even when this fixture was
  // imported by another spec hours before this test ran.
  const soon = Date.parse(scan.checkedAt) + 29 * 3_600_000
  answer = {
    ...scan,
    domain: "short.example.com",
    lifetimeHours: 160,
    renewalWindowHours: 80,
    ocspServers: ["http://ocsp.example.test"],
    certificate: {
      ...scan.certificate,
      notBefore: new Date(soon - 160 * 3_600_000).toISOString(),
      notAfter: new Date(soon).toISOString(),
      daysLeft: 1,
      expiring: true,
    },
  }
  await page.getByLabel("Domain to scan").fill("short.example.com")
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect(detail("Lifetime")).toHaveText("160 hours, renewal due in the last 80 hours")
  await expect(page.locator('dt:text-is("OCSP") + dd')).toHaveText("http://ocsp.example.test")
  await expect(certificate).toContainText("29 hours left")
  await expect(certificate).toHaveAttribute("data-tone", "warning")
})

/*
 * The page as the deployment pages read: each view opens on its identity
 * line, the report draws the way the scan reached the name, and nothing opens
 * on a row of tiles. Every site and the request tester had no spec until now.
 */

const stale = {
  state: "stale",
  site: "app.example.com",
  match: "exact",
  detail: "The file on disk was renewed after nginx last read it.",
}

test("the report opens on its target and the chain it was served, not on tiles", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await scans(page)
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/proxy/tls?domain=app.example.com")
    const identity = page.locator("[data-slot='host-identity']")
    await expect(identity.getByRole("heading", { name: "app.example.com" })).toBeVisible()
    await expect(identity.locator("[data-slot='grade']")).toHaveText("grade B")
    await expect(identity.locator("[data-slot='grade']")).toHaveClass(/text-warning/)
    await expect(identity.getByText("A trusted certificate with headers to improve")).toBeVisible()
    await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)
    await expect(page.locator("[data-slot='stat-tile']")).toHaveCount(0)
    const steps = page.locator("[data-slot='chain-node'] .eyebrow")
    await expect(steps).toHaveText([
      "Visitor",
      "Domain",
      "Served by",
      "Certificate",
      "Intermediate",
      "Root",
    ])
    const root = page.locator("[data-slot='chain-node']").last()
    await expect(root).toContainText("ISRG Root X1")
    await expect(root).toHaveAttribute("data-tone", "success")
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
  }
})

test("the chain is in its place and at its height while the first scan runs", async ({ page }) => {
  await mockProxy(page, { included: true })
  // Each width holds its own first answer until it has been measured.
  let release = () => {}
  let held = Promise.resolve()
  await page.route("**/api/v1/certificates/scan**", async (route) => {
    await held
    await json(route, scan)
  })
  for (const width of [1280, 390]) {
    held = new Promise<void>((resolve) => (release = resolve))
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/proxy/tls?domain=app.example.com")
    await expect(page.getByText(/Handshaking, probing each TLS version/)).toBeVisible()
    const chain = page.locator("[data-slot='tls-chain']")
    await expect(page.locator("[data-slot='wire-flow']")).toHaveCount(0)
    await risen(page)
    const before = await chain.boundingBox()
    release()
    await expect(page.locator("[data-slot='grade']")).toHaveText("grade B")
    await risen(page)
    const after = await chain.boundingBox()
    expect(after?.y).toBe(before?.y)
    expect(Math.abs((after?.height ?? 0) - (before?.height ?? 0))).toBeLessThanOrEqual(1)
  }
})

test("the report's menu takes it elsewhere and asks again", async ({ page }) => {
  await mockProxy(page, { included: true })
  const seen = await scans(page, () => ({ ...scan, origin: { ...stale, state: "current" } }))
  await page.goto("/proxy/tls?domain=app.example.com")
  await expect(page.locator("[data-slot='grade']")).toBeVisible()
  await page.getByRole("button", { name: "More actions for app.example.com" }).click()
  const menu = page.getByRole("menu")
  for (const verb of ["Scan again", "Copy as Markdown", "Download JSON", "Download chain.pem"])
    await expect(menu.getByRole("menuitem", { name: verb })).toBeVisible()
  const download = page.waitForEvent("download")
  await menu.getByRole("menuitem", { name: "Download JSON" }).click()
  expect((await download).suggestedFilename()).toMatch(/tls\.json$/)

  await page.getByRole("button", { name: "More actions for app.example.com" }).click()
  await page.getByRole("menuitem", { name: "Scan again" }).click()
  await expect.poll(() => seen.length).toBe(2)

  // What answered opens its site's own page.
  const served = page.locator("[data-slot='chain-node']").filter({ hasText: "Served by" })
  await expect(served.getByRole("link", { name: "app.example.com" })).toHaveAttribute(
    "href",
    "/proxy/sites/app.example.com",
  )
  await page.getByRole("button", { name: "More actions for app.example.com" }).click()
  await page.getByRole("menuitem", { name: "Send a request here" }).click()
  await expect(page).toHaveURL(/tool=request&url=https%3A%2F%2Fapp\.example\.com%2F$/)
})

for (const width of [390, 1440]) {
  test(`before a TLS scan the suggested domains fit without an empty chain at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockShowcase(page)
    await scans(page)
    await page.goto("/proxy/tls")
    await expect(page.getByRole("heading", { name: "Live TLS report" })).toBeVisible()
    await expect(page.getByRole("group", { name: "Suggested sites" })).toBeVisible()
    await expect(page.locator("[data-slot='tls-chain']")).toHaveCount(0)
    await expect(page.locator("[data-slot='chain-node']")).toHaveCount(0)
    const links = page.getByRole("group", { name: "Suggested sites" }).getByRole("link")
    await expect(links).toHaveCount(2)
    await risen(page)
    for (const link of await links.all()) await expect(link).toBeInViewport({ ratio: 1 })
    await page.getByRole("link", { name: /^Scan app\.example\.com$/ }).click()
    await expect(page).toHaveURL(/\/proxy\/tls\?domain=app\.example\.com$/)
    await expect(page.locator("[data-slot='grade']")).toHaveText("grade B")
  })
}

test("a stored report read by a read-only account offers no reload", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/auth/session", (route) => json(route, readOnly))
  const seen = await scans(page)
  await page.route(
    (url) => url.pathname === "/api/v1/certificates/reports",
    (route) =>
      json(route, [
        { id: 7, grade: "B", daysLeft: 44, reachable: true, checkedAt: now },
        {
          id: 6,
          grade: "C",
          daysLeft: 45,
          reachable: true,
          checkedAt: new Date(Date.now() - 86_400_000).toISOString(),
        },
      ]),
  )
  await page.route("**/api/v1/certificates/reports/7", (route) =>
    json(route, {
      id: 7,
      previousId: 6,
      report: { ...scan, origin: stale },
      changes: [{ area: "grade", title: "Grade", before: "C", after: "B" }],
    }),
  )
  await page.goto("/proxy/tls?domain=app.example.com")
  await expect(page.getByText("Stale, renewed on disk", { exact: true })).toBeVisible()
  const scansList = page.getByRole("list", { name: "Stored scans" })
  await expect(scansList.getByText("44 days left")).toBeVisible()
  await expect(scansList.getByText("45 days left")).toBeVisible()
  await expect(scansList.getByText("C", { exact: true })).toBeVisible()
  await expect(page.getByRole("list", { name: "Changes since the scan before" })).toBeVisible()
  await expect(page.getByRole("img", { name: /^(Grade|Days left) over time$/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Reload nginx" })).toHaveCount(0)
  await page.getByRole("button", { name: "More actions for app.example.com" }).click()
  await expect(page.getByRole("menuitem", { name: "Scan again" })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Copy as Markdown" })).toBeVisible()
  await page.keyboard.press("Escape")
  expect(seen).toHaveLength(0)
})

test("an administrator reloads a stale nginx from the report and it scans again", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const seen = await scans(page, () => ({ ...scan, origin: stale }))
  const reloads: string[] = []
  page.on("request", (request) => {
    if (/\/api\/v1\/proxy\/(test|reload)$/.test(request.url())) reloads.push(request.url())
  })
  await page.goto("/proxy/tls?domain=app.example.com")
  const proxy = page.locator("[data-slot='chain-node']").filter({ hasText: "Served by" })
  await expect(proxy).toHaveAttribute("data-tone", "warning")
  await expect(proxy).toContainText("stale, renewed on disk")
  await page.getByRole("button", { name: "Reload nginx" }).click()
  await expect.poll(() => seen.length).toBe(2)
  expect(reloads.map((url) => url.split("/").pop())).toEqual(["test", "reload"])
})

async function mockFleet(page: Page, body: object = fleet) {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/certificates/scans/latest", (route) => json(route, body))
}

for (const width of [390, 1440]) {
  test(`the three TLS tools open with their view controls in the same place at ${width}`, async ({
    page,
  }) => {
    await mockFleet(page)
    await page.setViewportSize({ width, height: 900 })
    const controls = page.locator("[data-slot=page-view-controls]")
    let origin
    for (const query of ["", "?view=fleet", "?tool=request"]) {
      await page.goto("/proxy/tls" + query)
      await expect(controls).toBeVisible()
      await risen(page)
      const { x, y } = (await controls.boundingBox())!
      origin ??= { x, y }
      expect({ x, y }).toEqual(origin)
    }
  })
}

test("TLS tools keep their links and history across the side list and picker", async ({ page }) => {
  await mockFleet(page)
  await page.route(/\/api\/v1\/certificates\/scan\?/, (route) => json(route, scan))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/proxy/tls?domain=app.example.com")
  const tools = page.getByRole("navigation", { name: "TLS tools" })
  const report = tools.getByRole("link", { name: "Live report" })
  const request = tools.getByRole("link", { name: "Request tester" })
  const everySite = tools.getByRole("link", { name: "Every site" })
  await expect(report).toHaveAttribute("aria-current", "page")
  await expect(tools.getByRole("link")).toHaveCount(3)
  await expect(request).toHaveAttribute("href", "/proxy/tls?domain=app.example.com&tool=request")
  await request.click()
  await expect(request).toHaveAttribute("aria-current", "page")
  await expect(page.getByText("Nothing sent yet.")).toBeVisible()
  await expect(report).toHaveAttribute("href", "/proxy/tls?domain=app.example.com")

  await page.setViewportSize({ width: 1280, height: 900 })
  const picker = page.locator("[data-slot=page-view-picker]")
  await expect(picker).toContainText("Request tester")
  await expect(tools).toHaveCount(0)
  await openPageViews(page)
  await expect(everySite).toHaveAttribute("href", "/proxy/tls?view=fleet")
  await everySite.click()
  await expect(picker).toContainText("Every site")
  await expect(page.getByRole("list", { name: "Every site" })).toBeVisible()
  await page.goBack()
  await expect(picker).toContainText("Request tester")
  await openPageViews(page)
  await report.click()
  await expect(picker).toContainText("Live report")
  await expect(page.getByLabel("Domain to scan")).toHaveValue("app.example.com")
})

test("every site opens on its figures in words and lists one-line cards", async ({ page }) => {
  await mockFleet(page)
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/proxy/tls?view=fleet")
    const identity = page.locator("[data-slot='host-identity']")
    await expect(identity.getByRole("heading", { name: "Every site" })).toBeVisible()
    await expect(identity).toContainText("6 names")
    // The worst of the reports is the line's state; the counts are the chips
    // over the list, and are not said on the line as well.
    await expect(identity).toContainText("1 unreachable")
    await expect(identity).not.toContainText("below A")
    await expect(page.getByRole("button", { name: /^Below A 3$/ })).toBeVisible()
    await expect(page.getByRole("button", { name: /^Expiring 1$/ })).toBeVisible()
    await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)
    await expect(page.locator("table")).toHaveCount(0)

    const rows = page.getByRole("list", { name: "Every site" }).locator("[data-slot='choice-row']")
    await expect(rows).toHaveCount(6)
    // Worst first, a name never scanned last.
    await expect(rows.first()).toContainText("old.example.com")
    await expect(rows.last()).toContainText("staging.example.com")
    await risen(page)
    const heights = await rows.evaluateAll((items) =>
      items.map((item) => Math.round(item.getBoundingClientRect().height)),
    )
    expect(new Set(heights).size).toBe(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
  }
})

test("a fleet card opens its report, and the chips and search narrow the list", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  // The scan's route would answer the fleet's too, so the fleet's is set after it.
  const seen = await scans(page)
  await page.route("**/api/v1/certificates/scans/latest", (route) => json(route, fleet))
  await page.goto("/proxy/tls?view=fleet")
  const list = page.getByRole("list", { name: "Every site" })
  await page.getByRole("button", { name: /^Expiring/ }).click()
  await expect(list.locator("[data-slot='choice-row']")).toHaveCount(1)
  await page.getByRole("button", { name: /^All/ }).click()
  await page.getByPlaceholder("Domain, port or site").fill("993")
  await expect(list.locator("[data-slot='choice-row']")).toHaveCount(1)
  await page.getByRole("link", { name: "Open the report for mail.example.com:993" }).click()
  await expect(page).toHaveURL(/\/proxy\/tls\?domain=mail\.example\.com%3A993$/)
  await expect.poll(() => seen.length).toBe(1)
  expect(seen[0].searchParams.get("domain")).toBe("mail.example.com")
  expect(seen[0].searchParams.get("port")).toBe("993")
})

test("every site scans them all, watches the chosen and exports what is shown", async ({
  page,
}) => {
  await mockFleet(page)
  const started: string[] = []
  const watched: unknown[] = []
  await page.route("**/api/v1/certificates/scan-all", (route) => {
    started.push(route.request().method())
    return json(route, { id: "job-1", kind: "tls.scan-all", status: "running", lines: [] })
  })
  await page.route("**/api/v1/certificates/watched", (route) => {
    if (route.request().method() === "POST") watched.push(route.request().postDataJSON())
    return json(route, {})
  })
  await page.route("**/api/v1/jobs/**", (route) =>
    json(route, {
      job: { id: "job-1", kind: "tls.scan-all", status: "running" },
      lines: [],
    }),
  )
  await page.goto("/proxy/tls?view=fleet")
  await page.getByRole("checkbox", { name: "Select legacy.example.com" }).click()
  await page.getByRole("checkbox", { name: "Select shop.example.com" }).click()
  // shop is watched already, so only legacy is asked for.
  await page.getByRole("button", { name: "Watch 1" }).click()
  await expect.poll(() => watched).toEqual([{ domain: "legacy.example.com", port: 443 }])

  await page.getByRole("button", { name: "More actions for every site" }).click()
  const download = page.waitForEvent("download")
  await page.getByRole("menuitem", { name: "Export CSV" }).click()
  expect((await download).suggestedFilename()).toBe("tls-fleet.csv")

  await page.getByRole("button", { name: "Scan all sites" }).click()
  await expect.poll(() => started).toEqual(["POST"])
})

test("every site holds its place while the reports are read", async ({ page }) => {
  await mockProxy(page, { included: true })
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/certificates/scans/latest", async (route) => {
    await held
    await json(route, fleet)
  })
  await page.goto("/proxy/tls?view=fleet")
  await expect(page.getByText("reading the stored reports")).toBeVisible()
  await risen(page)
  const before = await page.getByRole("heading", { name: "Names" }).boundingBox()
  release()
  await expect(page.getByRole("list", { name: "Every site" })).toBeVisible()
  await risen(page)
  const after = await page.getByRole("heading", { name: "Names" }).boundingBox()
  expect(after?.y).toBe(before?.y)
})

test("a read-only account reads every site and is offered nothing to run", async ({ page }) => {
  await mockFleet(page)
  await page.route("**/api/v1/auth/session", (route) => json(route, readOnly))
  await page.goto("/proxy/tls?view=fleet")
  await expect(page.getByRole("list", { name: "Every site" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Scan all sites" })).toHaveCount(0)
  await expect(page.getByRole("checkbox")).toHaveCount(0)
})

test("a host with no name to scan says so, with the way to its sites", async ({ page }) => {
  await mockFleet(page, { targets: [] })
  await page.goto("/proxy/tls?view=fleet")
  await expect(page.getByText("No name to scan yet")).toBeVisible()
  await expect(page.getByRole("link", { name: "Sites", exact: true }).last()).toHaveAttribute(
    "href",
    "/proxy/sites",
  )
})

test("the request tester answers on its identity line and walks the redirect chain", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const sent: unknown[] = []
  await page.route("**/api/v1/proxy/tools/request", (route) => {
    sent.push(route.request().postDataJSON())
    return json(route, requestResult)
  })
  for (const width of [1280, 390]) {
    sent.length = 0
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/proxy/tls?tool=request")
    await expect(
      page.locator("[data-slot='host-identity']").getByRole("heading", { name: "Request tester" }),
    ).toBeVisible()
    await expect(page.getByText("Nothing sent yet.")).toBeVisible()
    await page.getByRole("radio", { name: "http", exact: true }).click()
    await page.getByLabel("Domain").fill("app.example.com")
    await page.getByRole("button", { name: "Send" }).click()
    await expect(page).toHaveURL(/tool=request&url=http%3A%2F%2Fapp\.example\.com%2F$/)
    expect(sent).toEqual([
      { url: "http://app.example.com/", method: "GET", headers: [], connectTo: "127.0.0.1" },
    ])
    const identity = page.locator("[data-slot='host-identity']")
    await expect(identity.getByRole("heading")).toHaveText("https://app.example.com/")
    await expect(identity).toContainText("answered 200")
    await expect(identity).toContainText("first byte 12 ms")
    await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)

    const chain = page
      .getByRole("list", { name: "Redirect chain" })
      .locator("[data-slot='choice-row']")
    await expect(chain).toHaveCount(2)
    await risen(page)
    const heights = await chain.evaluateAll((items) =>
      items.map((item) => Math.round(item.getBoundingClientRect().height)),
    )
    expect(new Set(heights).size).toBe(1)
    await page.getByRole("button", { name: "Show GET http://app.example.com/" }).click()
    await expect(identity.getByRole("heading")).toHaveText("http://app.example.com/")
    await expect(identity).toContainText("answered 301")
    await expect(page.getByRole("link", { name: "app.example.com" }).first()).toHaveAttribute(
      "href",
      "/proxy/sites/app.example.com",
    )
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
  }
})

test("the request tester copies its request as curl", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await mockProxy(page, { included: true })
  await page.goto("/proxy/tls?tool=request&url=https%3A%2F%2Fapp.example.com%2Fhealth")
  await page.getByRole("button", { name: "Copy as curl" }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "curl -sS -i --resolve app.example.com:443:127.0.0.1 'https://app.example.com/health'",
  )
})

test("a read-only account cannot send, and a host without nginx is told so", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/auth/session", (route) => json(route, readOnly))
  await page.goto("/proxy/tls?tool=request&url=https%3A%2F%2Fapp.example.com%2F")
  await expect(page.getByText("sending requests needs an administrator")).toBeVisible()
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled()

  await page.unroute("**/api/v1/auth/session")
  await page.route("**/api/v1/proxy/status", (route) =>
    json(route, { ...availability, nginx: false, nginxVersion: "" }),
  )
  await page.goto("/proxy/tls?tool=request")
  await expect(page.getByText("nginx is not installed here")).toBeVisible()
  await expect(page.getByRole("link", { name: "Install" })).toHaveAttribute("href", "/proxy")
  await expect(page.getByRole("button", { name: "Send" })).toHaveCount(0)
})
