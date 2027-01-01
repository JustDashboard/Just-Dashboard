import { expect, test, type Page } from "@playwright/test"
import { currentDashboard } from "./current-dashboard"
import { mockDockerHost } from "./docker-fixture"
import { mockHost } from "./host-fixture"
import { navigationButton } from "./navigation-button"

/**
 * What a page costs before and beside what it shows: `scripts/page-weight.ts` prints the figures
 * for every route, these hold the ones that would come back unnoticed.
 */

test("a page waits for its code without starting over", async ({ page }) => {
  // React reports each time it changed the page to whoever stands here.
  await page.addInitScript(() => {
    const seen = { commits: 0 }
    Object.assign(window, {
      __seen: seen,
      __REACT_DEVTOOLS_GLOBAL_HOOK__: {
        supportsFiber: true,
        renderers: new Map(),
        checkDCE() {},
        inject: () => 1,
        onCommitFiberUnmount() {},
        onPostCommitFiberRoot() {},
        onCommitFiberRoot: () => seen.commits++,
      },
    })
  })
  await mockDockerHost(page)
  // A slow line: React and the router are here, the shell's own code is still on its way.
  let asked = 0
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    if (++asked >= 24) await new Promise((resolve) => setTimeout(resolve, 2000))
    await route.continue()
  })
  await page.goto("/docker/containers")
  await expect(page.getByRole("heading", { name: "Containers", level: 1 })).toBeVisible({
    timeout: 20_000,
  })
  expect(asked, "the shell's code was held back").toBeGreaterThan(24)
  // It was several hundred, one empty pass after another for as long as the wait lasted.
  const commits = await page.evaluate(
    () => (window as unknown as { __seen: { commits: number } }).__seen.commits,
  )
  expect(commits).toBeLessThan(100)
})

test("sign-in is in the page as the server sends it, not put in place by a script", async ({
  request,
}) => {
  const html = await (await request.get("/login")).text()
  expect(html).not.toContain('<div hidden id="S:')
  expect(html.indexOf("<form")).toBeGreaterThan(html.indexOf("<body"))
})

test("a link asks for its page when it is about to be pressed, not when it is in view", async ({
  page,
}) => {
  const asked: string[] = []
  page.on("request", (request) => {
    if (request.headers()["rsc"]) asked.push(new URL(request.url()).pathname)
  })
  await mockDockerHost(page)
  await page.goto("/docker/containers")
  await expect(page.getByRole("heading", { name: "Containers", level: 1 })).toBeVisible()
  await page.waitForLoadState("networkidle")
  expect(asked).toEqual([])

  const images = page
    .getByRole("navigation", { name: "Sidebar" })
    .getByRole("link", { name: "Images", exact: true })
  // The page's scripts are asked for once its answer has been read.
  const code = page.waitForRequest("**/_next/static/chunks/*.js")
  await images.hover()
  await code
  // What came back is what the press opens, now and the next time.
  const fetched = asked.length
  await images.click()
  await expect(page).toHaveURL(/\/docker\/images$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/docker\/containers$/)
  await images.click()
  await expect(page).toHaveURL(/\/docker\/images$/)
  expect(asked.slice(fetched).filter((path) => path === "/docker/images")).toEqual([])
})

test("a load has the server look for a new version, whatever was answered before the shell drew", async ({
  page,
}) => {
  await mockDockerHost(page)
  // The document asks for the first readings itself, and here has one before any code runs.
  const answered = page.waitForResponse("**/api/v1/docker/ping**")
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    await answered
    await route.continue()
  })
  const report = page.waitForRequest("**/api/v1/dashboard/update?**")
  await page.goto("/docker/containers")
  expect(new URL((await report).url()).searchParams.get("nudge")).toBe("true")
})

test("a tab that outlived an update loads the next page anew, and stays one tab until then", async ({
  page,
}) => {
  await mockDockerHost(page)
  // The report is read as the page opens and once more some seconds later, here from a server
  // that was updated in between.
  let update = () => {}
  const updated = new Promise<void>((resolve) => (update = resolve))
  let reads = 0
  await page.route("**/api/v1/dashboard/update**", async (route) => {
    const first = ++reads === 1
    if (!first) await updated
    await route.fulfill({ json: currentDashboard(first ? "1.0.0" : "1.0.1") })
  })
  await page.goto("/docker/containers")
  await expect(page.getByRole("heading", { name: "Containers", level: 1 })).toBeVisible()
  await page.evaluate(() => Object.assign(window, { sameTab: true }))
  const sameTab = () => page.evaluate(() => "sameTab" in window)
  const link = (name: string) =>
    page.getByRole("navigation", { name: "Sidebar" }).getByRole("link", { name, exact: true })

  await link("Images").click()
  await expect(page).toHaveURL(/\/docker\/images$/)
  expect(await sameTab()).toBe(true)

  const answered = page.waitForResponse(
    async (answer) =>
      answer.url().includes("/dashboard/update") && (await answer.text()).includes("1.0.1"),
  )
  update()
  await answered
  await expect(page).toHaveURL(/\/docker\/images$/)
  expect(await sameTab()).toBe(true)
  await link("Containers").click()
  await expect(page).toHaveURL(/\/docker\/containers$/)
  await expect(page.getByRole("heading", { name: "Containers", level: 1 })).toBeVisible()
  expect(await sameTab()).toBe(false)
})

/** How often the words of the page's heading can be read in its pane. */
const timesNamed = (page: Page) =>
  page.locator("[data-slot=sidebar-inset]").evaluate((pane) => {
    const name = pane.querySelector("h1")?.textContent?.trim()
    if (!name) return 0
    return [...pane.querySelectorAll("*")].filter((element) => {
      const own = [...element.childNodes].some(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim() === name,
      )
      const { width, height } = element.getBoundingClientRect()
      return own && width > 2 && height > 2
    }).length
  })

test("a phone says a page's name once, with a line of its own for it and without", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockDockerHost(page)
  await page.goto("/account/keys")
  const heading = page.getByRole("heading", { level: 1 })
  await expect(page.locator("[data-identity]").first()).toBeVisible()
  await expect(heading).toHaveText("API keys")
  // Its own line names it, so the title above it is for a screen reader alone.
  await expect.poll(() => timesNamed(page)).toBe(1)
  expect((await heading.boundingBox())!.width).toBeLessThan(3)

  // On to a page without such a line, in the same pane: its title is drawn again.
  await navigationButton(page).click()
  await page
    .getByRole("navigation", { name: "Sidebar" })
    .getByRole("link", { name: "Sessions", exact: true })
    .click()
  await expect(page).toHaveURL(/\/account\/sessions$/)
  await expect(heading).toHaveText("Sessions")
  await expect(page.locator("[data-identity]")).toHaveCount(0)
  await expect.poll(() => timesNamed(page)).toBe(1)
  expect((await heading.boundingBox())!.width).toBeGreaterThan(20)
})

for (const width of [390, 1440]) {
  test(`a figure added to a card restyles that card, not the page, at ${width}`, async ({
    browser,
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockHost(page)
    await page.goto("/metrics")
    const title = page.locator("main section header h2").first()
    await expect(title).toBeVisible()
    await page.waitForLoadState("networkidle")

    // The browser says itself how many elements it restyled. A live figure can land in the same
    // moment, so the least of a few tries is what the added element cost.
    const costs: number[] = []
    for (let tries = 0; tries < 4; tries++) {
      await browser.startTracing(page, { categories: ["devtools.timeline"] })
      await title.evaluate((heading) => {
        const added = document.createElement("i")
        heading.append(added)
        void document.body.offsetWidth
        added.remove()
        void document.body.offsetWidth
      })
      const trace = JSON.parse((await browser.stopTracing()).toString()) as {
        traceEvents: { name: string; args?: { elementCount?: number } }[]
      }
      const restyled = trace.traceEvents
        .filter((event) => event.name === "UpdateLayoutTree")
        .map((event) => event.args?.elementCount ?? 0)
      expect(restyled.length).toBeGreaterThan(0)
      costs.push(Math.max(...restyled))
    }
    // It was 1,600 on a phone and 300 on a desk, for a `:has()` that searched the page or its block.
    expect(Math.min(...costs)).toBeLessThan(40)
  })
}
