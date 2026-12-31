import { expect, test, type Locator } from "@playwright/test"
import { mockContainerStorage, VOLUME } from "./container-storage-fixture"
import { N8N } from "./container-page-fixture"
import { mockImages } from "./docker-images-fixture"
import { risen } from "./risen"
import { mockStackDetail } from "./stack-detail-fixture"

/**
 * On a phone a tool's own ground runs to both sides of the screen, and what
 * stands on it keeps the page's inset: the bar over the files, the switcher
 * between panes, the search and the rows start and end on one line, under the
 * page's own name and picker (`--tool-inset`).
 */
const INSET = 20

const NGINX = "a1".repeat(32)

test.use({ hasTouch: true, isMobile: true })

const span = async (box: Locator) => {
  await expect(box).toBeVisible()
  const { x, width } = (await box.boundingBox())!
  return [Math.round(x), Math.round(x + width)]
}

for (const width of [320, 390, 430]) {
  const edges = [INSET, width - INSET]

  test(`a container's files start and end on the page's edge at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockContainerStorage(page)
    await page.goto(`/docker/containers/${N8N}?tab=mounts`)
    const row = page.locator(`[data-entry-path="${VOLUME}/config"]`)
    await expect(row).toBeVisible()
    await risen(page)
    const strip = page.locator("[data-slot=pane-header]").filter({
      has: page.getByRole("button", { name: "Back to previous folder" }),
    })
    expect(await span(strip)).toEqual(edges)
    expect(await span(page.locator("[data-slot=pane-bar] > div").last())).toEqual(edges)
    expect((await span(row.getByRole("checkbox")))[0]).toBe(INSET)
    // The last mark of a row ends there too; the finger's box reaches past it.
    expect((await span(row.getByRole("link", { name: "Download" }).locator("svg")))[1]).toBe(
      width - INSET,
    )
  })

  test(`a stack's log starts and ends on the page's edge at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockStackDetail(page)
    await page.goto("/docker/stacks/shop?tab=logs")
    await expect(page.getByLabel("Log lines")).toBeVisible()
    await risen(page)
    const search = page.getByLabel("Filter the stream").locator("xpath=ancestor::form[1]")
    expect(await span(search)).toEqual(edges)
    expect(await span(page.locator("[data-slot=pane-bar] > div").last())).toEqual(edges)
    const download = page.getByRole("button", { name: "Export", exact: true })
    expect((await span(download.locator("svg")))[1]).toBe(width - INSET)
    expect((await span(download))[1]).toBeLessThanOrEqual(width)
  })

  test(`an image's layers start and end on the page's edge at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockImages(page)
    await page.goto(`/docker/images/${NGINX}?tab=layers`)
    const rows = page.locator("[data-slot=image-layers] tbody tr")
    await expect(rows.first()).toBeVisible()
    await risen(page)
    // Where the words of the first and the last cell drawn begin and end.
    const words = await rows.first().evaluate((row) => {
      const drawn = [...row.children].filter((cell) => cell.getClientRects().length > 0)
      const range = document.createRange()
      const box = (cell: Element) => {
        range.selectNodeContents(cell)
        return range.getBoundingClientRect()
      }
      return [box(drawn[0]).left, box(drawn[drawn.length - 1]).right].map(Math.round)
    })
    expect(words).toEqual(edges)
  })
}
