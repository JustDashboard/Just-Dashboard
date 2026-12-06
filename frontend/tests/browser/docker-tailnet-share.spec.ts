import { expect, test, type Page } from "@playwright/test"
import { mockContainers } from "./docker-containers-fixture"

/**
 * A port bound to 127.0.0.1, seen from another machine (tailnet-shares.md).
 * The suite's server answers on 127.0.0.1, where that address is this
 * server's and the tag stays a link; so the page is opened by another name
 * that Chromium resolves to the same server, as a browser reaching the
 * dashboard over Tailscale would.
 */

const ELSEWHERE = "http://dash.tailnet.test"
const base = new URL(process.env.JD_BROWSER_BASE_URL ?? "http://127.0.0.1:43117")
const origin = `${ELSEWHERE}:${base.port}`

test.use({
  launchOptions: { args: [`--host-resolver-rules=MAP dash.tailnet.test ${base.hostname}`] },
})

const shopAPI = "b2c3d4e5f6a1".padEnd(64, "0")
const URL_ON_TAILNET = "https://node.tail1234.ts.net:22000"

async function mockShares(page: Page, { available = true }: { available?: boolean } = {}) {
  const shares: object[] = []
  const posted: unknown[] = []
  const status = available
    ? { available: true, hostname: "node.tail1234.ts.net", https: true }
    : { available: false, detail: "Tailscale is not installed on this host.", https: false }
  await page.route(/\/api\/v1\/docker\/tailnet-shares(\/\d+)?$/, async (route) => {
    const request = route.request()
    if (request.method() === "POST") {
      posted.push(request.postDataJSON())
      shares.splice(0, shares.length, {
        id: 1,
        port: 22000,
        url: URL_ON_TAILNET,
        upstreamPort: 3000,
        containerId: shopAPI,
        containerName: "shop-api",
        containerPort: 3000,
        published: true,
        createdBy: "operator",
        createdAt: new Date().toISOString(),
      })
      return route.fulfill({ json: shares[0] })
    }
    if (request.method() === "DELETE") {
      shares.splice(0, shares.length)
      return route.fulfill({ status: 204 })
    }
    return route.fulfill({ json: { status, shares } })
  })
  return posted
}

const portTag = (page: Page) =>
  page
    .locator('[role=row][data-workspace-name="shop-api"]')
    .getByRole("button", { name: /3000 → 3000/ })

test("from another machine a loopback port is offered on the tailnet, not linked to 127.0.0.1", async ({
  page,
}) => {
  await mockContainers(page)
  const posted = await mockShares(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${origin}/docker/containers`)

  await expect(page.locator('a[href^="http://127.0.0.1"]')).toHaveCount(0)
  await portTag(page).click()
  const popover = page.getByRole("dialog", { name: "This server only" })
  await expect(popover).toContainText("opens your own computer")
  await expect(popover).toContainText("node.tail1234.ts.net")
  await popover.getByRole("button", { name: "Share on tailnet" }).click()

  expect(posted).toEqual([{ containerId: shopAPI, hostPort: 3000 }])
  const shared = page.getByRole("dialog", { name: "Shared on your tailnet" })
  await expect(shared.getByRole("link", { name: URL_ON_TAILNET })).toHaveAttribute(
    "href",
    URL_ON_TAILNET,
  )
  await expect(shared.getByRole("link", { name: URL_ON_TAILNET })).not.toHaveAttribute(
    "target",
    /.+/,
  )

  await shared.getByRole("button", { name: "Stop sharing" }).click()
  await expect(page.getByRole("dialog", { name: "This server only" })).toBeVisible()
  await expect(
    page
      .getByRole("dialog", { name: "This server only" })
      .getByRole("button", { name: "Share on tailnet" }),
  ).toBeVisible()
})

test("without Tailscale the popover says why and points at an SSH tunnel", async ({ page }) => {
  await mockContainers(page)
  await mockShares(page, { available: false })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${origin}/docker/containers`)

  await portTag(page).click()
  const popover = page.getByRole("dialog", { name: "This server only" })
  await expect(popover).toContainText("Tailscale is not installed on this host.")
  await expect(popover).toContainText("SSH tunnel")
  await expect(popover.getByRole("button")).toHaveCount(0)
})

test("on this server the loopback port is still a link", async ({ page }) => {
  await mockContainers(page)
  await mockShares(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")

  await expect(
    page.locator('[role=row][data-workspace-name="shop-api"] a[href="http://127.0.0.1:3000"]'),
  ).toBeVisible()
})
