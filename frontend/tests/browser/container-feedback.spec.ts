import { expect, test, type Locator, type Page, type Route } from "@playwright/test"
import { mockContainerPage, N8N, RUNNER } from "./container-page-fixture"
import { mockContainerStorage, VOLUME } from "./container-storage-fixture"
import { choosePageView } from "./page-views"

const detail = `/docker/containers/${N8N}`
const api = `**/api/v1${detail}`
const events = "**/api/v1/docker/events?**"
const unavailable = (route: Route) =>
  route.fulfill({
    status: 503,
    json: { error: { code: "unavailable", message: "Read unavailable" } },
  })

/**
 * Fails every read of an address for as long as it says. Not the first request alone: a page's
 * first reads are asked for by its document, and one of those that failed is asked again by the
 * page before anybody is told (`lib/early-reads.ts`).
 */
async function failing(page: Page, address: string) {
  const reads = { fail: true }
  await page.route(address, (route) => (reads.fail ? unavailable(route) : route.fallback()))
  return reads
}

test.use({ viewport: { width: 1440, height: 900 } })

test("a failed first read and a failed refresh recover without losing the last identity", async ({
  page,
}) => {
  await mockContainerPage(page)
  const first = await failing(page, api)
  await page.goto(detail)
  const retry = page.getByRole("button", { name: "Try again", exact: true })
  await expect(retry).toBeVisible()
  first.fail = false
  await retry.click()
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity).toContainText("automations-n8n-1")
  await page.route(api, unavailable, { times: 1 })
  await page.keyboard.press("r")
  const stale = page.getByText("Not updating", { exact: true })
  await expect(stale).toBeVisible({ timeout: 12000 })
  await expect(identity).toContainText("automations-n8n-1")
  await retry.click()
  await expect(stale).toHaveCount(0)
})

test("an open browser socket cannot turn a disconnected Docker feed into live history", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.route(events, (route) =>
    route.fulfill({ json: { listening: false, buffered: 0, events: [] } }),
  )
  await page.goto(detail)
  await expect(page.getByText("Not listening to Docker events")).toBeVisible()
  await expect(page.getByText(/Nothing has happened/)).toHaveCount(0)
  await choosePageView(page, "Usage")
  await expect(page.getByText("Not listening", { exact: true })).toBeVisible()
  await expect(page.getByText("No crashes")).toHaveCount(0)
  await choosePageView(page, "Logs")
  await page.getByRole("tab", { name: "Events" }).click()
  await expect(page.getByText("Not listening", { exact: true })).toBeVisible()
  await expect(page.getByText("The Docker event stream is not connected")).toBeVisible()
})

test("the event views offer a retry after a failed read and recover independently", async ({
  page,
}) => {
  await mockContainerPage(page)
  const feed = await failing(page, events)
  const retry = page.getByRole("button", { name: "Try again", exact: true })
  const recover = async () => {
    await expect(retry).toBeVisible()
    feed.fail = false
    await retry.click()
  }
  await page.goto(detail)
  await recover()
  await expect(page.getByRole("list", { name: "Recent events" })).toBeVisible()
  // Each view as the first thing opened: one that is opened from another draws what that read.
  feed.fail = true
  await page.goto(`${detail}?tab=usage`)
  await expect(page.getByText("Unavailable", { exact: true })).toBeVisible()
  await recover()
  await expect(page.getByText("Unavailable", { exact: true })).toHaveCount(0)
  // The tab count reads the same endpoint before the Events pane opens.
  feed.fail = true
  await page.goto(`${detail}?tab=logs`)
  await page.getByRole("tab", { name: "Events" }).click()
  await recover()
  await expect(retry).toHaveCount(0)
  await expect(page.getByText(/^[0-9]+ events$/).first()).toBeVisible()
})

test("a writable layer read failure leaves the mount open and Not kept available for retry", async ({
  page,
}) => {
  await mockContainerStorage(page)
  await page.route(api + "/changes", unavailable, { times: 1 })
  await page.goto(detail + "?tab=mounts")
  await expect(page.getByText("database.sqlite", { exact: true }).first()).toBeVisible()
  const layer = page
    .getByRole("navigation", { name: "Mounts" })
    .getByRole("button")
    .filter({ hasText: "Not kept" })
  await expect(layer).toContainText("Unknown")
  await layer.click()
  await page.getByRole("button", { name: "Try again", exact: true }).click()
  await expect(layer).toContainText("1 path")
  await expect(page.getByRole("table", { name: "Paths not kept" })).toBeVisible()
})

test("a closed container shell offers a fresh connection", async ({ page }) => {
  await mockContainerPage(page)
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/[0-9a-f]+\/exec/, (s) =>
    s.close({ code: 1011, reason: "Disconnected" }),
  )
  await page.goto(detail + "?tab=shell")
  await expect(page.getByRole("button", { name: "Open new shell" })).toBeVisible()
  await expect(page.getByText(/session is still running/i)).toHaveCount(0)
})

test("a scrollback count belongs only to the query last searched", async ({ page }) => {
  await mockContainerPage(page)
  await page.goto(detail + "?tab=shell")
  await expect(page.locator(".xterm-rows")).toContainText("Alpine")
  await page.getByRole("button", { name: /Search scrollback/ }).click()
  const input = page.getByLabel("Find in scrollback")
  await input.fill("Alpine")
  await expect(page.getByText("none", { exact: true })).toHaveCount(0)
  await input.press("Enter")
  const count = page.getByText(/^\d+\/\d+$/)
  await expect(count).toBeVisible()
  await input.fill("missing")
  await expect(count).toHaveCount(0)
  await input.press("Enter")
  await expect(page.getByText("none", { exact: true })).toBeVisible()
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("readings and file actions fit without sideways scrolling", async ({ page }) => {
    await mockContainerStorage(page)
    await page.goto(detail)
    const panel = page.locator('[data-page-views] > [role="tabpanel"][data-state="active"]')
    const fits = () =>
      expect.poll(() => panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await expect(page.getByRole("list", { name: "Recent events" })).toBeVisible()
    await fits()
    await choosePageView(page, "Usage")
    await expect(page.getByTestId("container-usage")).toBeVisible()
    await fits()
    await choosePageView(page, "Environment")
    const reveal = page.getByRole("button", { name: "Reveal WEBHOOK_URL" })
    await expect(reveal).toBeVisible()
    await fits()
    expect(await reveal.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(370)
    await choosePageView(page, "Storage")
    const file = page.locator(`[data-entry-path="${VOLUME}/config"]`)
    const download = file.getByRole("link", { name: "Download" })
    await expect(download).toBeInViewport({ ratio: 1 })
    // The rows run to both sides of the screen and their last mark ends on the
    // page's inset; the finger's box around it reaches over the margin.
    const mark = (link: Locator) =>
      link.locator("svg").evaluate((el) => el.getBoundingClientRect().right)
    const downloadRight = await mark(download)
    expect(downloadRight).toBeLessThanOrEqual(370)

    // The parent row spans even the hidden columns. The visible columns
    // must still fill the table after stepping into a folder.
    await page.getByRole("button", { name: "nodes", exact: true }).dblclick()
    const nested = page.locator(`[data-entry-path="${VOLUME}/nodes/package.json"]`)
    const action = nested.getByRole("link", { name: "Download" })
    await expect(action).toBeInViewport({ ratio: 1 })
    const end = await mark(action)
    expect(end).toBeCloseTo(downloadRight, 0)
  })

  test("the full source name is available without covering Live", async ({ page }) => {
    await mockContainerPage(page)
    await page.goto(`/docker/containers/${RUNNER}?tab=logs`)
    const source = page.getByRole("combobox", { name: "Source" })
    await expect(source).toHaveAccessibleDescription("automations-runner-1")
    const live = page
      .getByRole("navigation", { name: "Log mode" })
      .getByRole("button", { name: "Live" })
    // The name has a line of its own over the modes, where it is read whole.
    const box = (await source.boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual((await live.boundingBox())!.y)
    const cut = await source.evaluate((el) =>
      [el, ...el.querySelectorAll("span")].some((part) => part.scrollWidth > part.clientWidth + 1),
    )
    expect(cut).toBe(false)
  })
})

for (const width of [390, 1440]) {
  test(`late events and a late Compose file keep the following headings in place at ${width}px`, async ({
    page,
  }) => {
    await mockContainerPage(page)
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ reducedMotion: "reduce" })
    const hold = async (url: string) => {
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      await page.route(
        url,
        async (route) => {
          await held
          await route.fallback()
        },
        { times: 1 },
      )
      return release
    }
    const top = async (name: string) => {
      const heading = page.getByRole("heading", { name, exact: true })
      await expect(heading).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      return (await heading.boundingBox())!.y
    }
    const releaseEvents = await hold(events)
    await page.goto(detail)
    await expect(page.getByLabel("Reading recent events")).toBeVisible()
    const ports = await top("Ports")
    releaseEvents()
    await expect(page.getByRole("list", { name: "Recent events" })).toBeVisible()
    expect(Math.abs((await top("Ports")) - ports)).toBeLessThanOrEqual(1)
    const releaseFile = await hold("**/api/v1/docker/stacks/automations/config")
    await choosePageView(page, "Configuration")
    await expect(page.getByLabel("Reading the Compose service")).toBeVisible()
    const runs = await top("Runs")
    releaseFile()
    await expect(page.getByLabel("The n8n service in compose.yaml")).toBeVisible()
    expect(Math.abs((await top("Runs")) - runs)).toBeLessThanOrEqual(1)
  })
}

test("a resource history retry keeps the selected range", async ({ page }) => {
  await mockContainerPage(page)
  const requests: string[] = []
  await page.route(api + "/stats/history?**", (route) => {
    requests.push(new URL(route.request().url()).searchParams.get("range") ?? "")
    return requests.length === 1 ? unavailable(route) : route.fallback()
  })
  await page.goto(detail + "?tab=usage")
  await page.getByRole("button", { name: "Try again", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Processor and memory" })).toBeVisible()
  expect(requests).toEqual(["1h", "1h"])
})

test("a failed log search retries the same source and window", async ({ page }) => {
  await mockContainerPage(page)
  const queries: URLSearchParams[] = []
  await page.route("**/api/v1/logs/search?**", (route) => {
    queries.push(new URL(route.request().url()).searchParams)
    return queries.length === 1 ? unavailable(route) : route.fallback()
  })
  await page.goto(detail + "?tab=logs")
  await page.getByRole("tab", { name: "Events" }).click()
  await page.getByRole("button", { name: "Output around this" }).first().click()
  await page.getByRole("button", { name: "Try again", exact: true }).click()
  await expect.poll(() => queries.length).toBe(2)
  for (const key of ["source", "since", "until"]) {
    expect(queries[0].get(key)).toBeTruthy()
    expect(queries[1].get(key)).toBe(queries[0].get(key))
  }
})

test("a failed folder read retries in the same mount", async ({ page }) => {
  await mockContainerStorage(page)
  await page.route("**/api/v1/files/list?**", unavailable, { times: 1 })
  await page.goto(detail + "?tab=mounts")
  await page.getByRole("button", { name: "Try again", exact: true }).click()
  await expect(page.locator(`[data-entry-path="${VOLUME}/config"]`)).toBeVisible()
})

test("an empty event feed is quiet only once Docker is listening", async ({ page }) => {
  await mockContainerPage(page)
  await page.route(events, (route) =>
    route.fulfill({ json: { listening: true, buffered: 0, events: [] } }),
  )
  await page.goto(detail)
  await expect(page.getByText(/Nothing has happened to it/)).toBeVisible()
  await choosePageView(page, "Usage")
  await expect(page.getByText("No crashes", { exact: true })).toBeVisible()
})

test("events already recorded stay readable when Docker stops listening", async ({ page }) => {
  await mockContainerPage(page)
  const event = {
    id: N8N,
    name: "automations-n8n-1",
    type: "container",
    time: new Date().toISOString(),
    action: "start",
    level: "info",
    source: "daemon",
    message: "Started",
  }
  await page.route(events, (route) =>
    route.fulfill({ json: { listening: false, buffered: 1, events: [event] } }),
  )
  await page.goto(detail)
  await expect(page.getByRole("list", { name: "Recent events" })).toContainText("Started")
  await expect(page.getByText("Not listening to Docker events")).toBeVisible()
  await page.getByRole("button", { name: "All events" }).click()
  await expect(page.getByRole("region", { name: "Container events" })).toContainText("Started")
  await expect(page.getByText("Not listening", { exact: true })).toBeVisible()
})
