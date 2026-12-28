import { expect, test, type Page } from "@playwright/test"
import { mockImages } from "./docker-images-fixture"
import { mockVolumes } from "./docker-volumes-fixture"
import { mockNetworks } from "./docker-networks-fixture"
import { DOCKER_DISK, mockDockerHost } from "./docker-fixture"
import { heldResponse, recordProgress } from "./progress-recording"

test.use({ viewport: { width: 1280, height: 900 } })
const progress = (page: Page) => page.locator("[data-slot=operation-progress]")

const imagesReclaim = (page: Page) => page.locator("[data-slot=image-reclaim]")

test("progress: docker-images-reclaim remains visible until Docker answers", async ({ page }) => {
  await mockImages(page)
  const held = await heldResponse(page, "/docker/cleanup", {
    reclaimed: 1024 ** 3,
    reports: [{ kind: "images", spaceReclaimed: 1024 ** 3, items: [] }],
  })
  await page.goto("/docker/images")
  await imagesReclaim(page).click()
  const dialog = page.getByRole("dialog", { name: "Reclaim space" })
  await dialog.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  )
  const before = await dialog.boundingBox()
  const footer = dialog.getByRole("button", { name: "Cancel", exact: true }).locator("..")
  await recordProgress(
    page,
    "docker-images",
    async () => {
      await dialog.getByRole("button", { name: /^Reclaim / }).click()
      await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled()
      await expect.poll(() => dialog.boundingBox()).toEqual(before)
      await expect(footer.locator("[data-slot=operation-progress]")).toBeVisible()
      await expect(progress(page).getByRole("progressbar")).not.toHaveAttribute("aria-valuenow")
      await page.keyboard.press("Escape")
      await expect(dialog).toBeVisible()
    },
    progress(page),
    async () => {
      held.release()
      await expect(dialog).toHaveCount(0)
    },
  )
  expect(held.calls()).toBe(1)
})

test("progress: docker-overview-cleanup reports a failed request and allows retry", async ({
  page,
}) => {
  await mockDockerHost(page)
  await page.route("**/api/v1/docker/disk-usage", (route) =>
    route.fulfill({
      json: {
        ...DOCKER_DISK,
        buildCacheSize: 2 * 1024 ** 3,
        buildCache: { ...DOCKER_DISK.buildCache, reclaimable: 2 * 1024 ** 3 },
      },
    }),
  )
  await page.route("**/api/v1/docker/cleanup/preview", (route) =>
    route.fulfill({
      json: {
        categories: [
          {
            key: "build-cache",
            label: "Build cache",
            items: 48,
            reclaimable: 1024 ** 3 * 2,
            recommended: true,
            destroys: false,
            cost: "The next build recreates its cache",
            examples: [],
          },
        ],
      },
    }),
  )
  const held = await heldResponse(
    page,
    "/docker/cleanup",
    { error: { code: "docker", message: "Docker refused the cleanup" } },
    500,
  )
  await page.goto("/docker")
  await page.getByRole("button", { name: /^Reclaim / }).click()
  const dialog = page.getByRole("dialog", { name: /^Reclaim/ })
  await recordProgress(
    page,
    "docker-overview-cleanup",
    () => dialog.getByRole("button", { name: "Remove", exact: true }).click(),
    progress(page),
    async () => {
      held.release()
      await expect(dialog.getByRole("button", { name: "Remove", exact: true })).toBeEnabled()
      await expect(page.getByText("Docker refused the cleanup")).toBeVisible()
    },
  )
})

test("progress: docker-volumes-prune waits in the active dialog", async ({ page }) => {
  await mockVolumes(page)
  const held = await heldResponse(page, "/docker/volumes/prune", { spaceReclaimed: 1, items: [] })
  await page.goto("/docker/volumes")
  // The list's own verb since 0.9.22, at the toolbar's end with the bytes it frees.
  await page.getByRole("button", { name: /^Reclaim \d/ }).click()
  const dialog = page.getByRole("dialog", { name: /^Reclaim/ })
  await recordProgress(
    page,
    "docker-volumes",
    () => dialog.getByRole("button", { name: "Reclaim", exact: true }).click(),
    progress(page),
    async () => {
      held.release()
      await expect(dialog).toHaveCount(0)
    },
  )
})

test("progress: docker-networks-prune keeps its reviewed selection", async ({ page }) => {
  await mockNetworks(page)
  const held = await heldResponse(page, "/docker/networks/prune", {
    items: ["old-staging"],
    skipped: [],
  })
  await page.goto("/docker/networks")
  await page.getByRole("button", { name: "More actions for networks" }).click()
  await page.getByRole("menuitem", { name: "Remove unused", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Remove unused networks" })
  await recordProgress(
    page,
    "docker-networks",
    () => dialog.getByRole("button", { name: "Remove 2", exact: true }).click(),
    progress(page),
    async () => {
      held.release()
      await expect(dialog).toHaveCount(0)
    },
  )
})

test("progress: reduced motion keeps a visible track and the phone keeps feedback in view", async ({
  page,
}) => {
  await mockImages(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: "reduce" })
  const held = await heldResponse(page, "/docker/cleanup", {
    reclaimed: 0,
    reports: [{ kind: "images", spaceReclaimed: 0, items: [] }],
  })
  await page.goto("/docker/images")
  await imagesReclaim(page).click()
  const dialog = page.getByRole("dialog", { name: "Reclaim space" })
  await dialog.getByRole("button", { name: /^Reclaim / }).click()
  const working = progress(page)
  await expect(working).toBeInViewport()
  const bar = working.getByRole("progressbar")
  await expect(bar).not.toHaveAttribute("aria-valuenow")
  await expect(bar.locator("span")).toHaveCSS("animation-name", "none")
  const track = await bar.boundingBox()
  const fill = await bar.locator("span").boundingBox()
  expect(fill!.width).toBeGreaterThanOrEqual(track!.width - 1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  held.release()
  await expect(dialog).toHaveCount(0)
})

test("progress: a refused cleanup report never adds a completed success message", async ({
  page,
}) => {
  await mockImages(page)
  const held = await heldResponse(page, "/docker/cleanup", {
    reclaimed: 0,
    reports: [
      { kind: "build-cache", spaceReclaimed: 0, items: [], error: "Docker refused the prune" },
    ],
  })
  await page.goto("/docker/images")
  await imagesReclaim(page).click()
  const dialog = page.getByRole("dialog", { name: "Reclaim space" })
  await dialog.getByRole("button", { name: /^Reclaim / }).click()
  await expect(progress(page)).toBeVisible()
  held.release()
  await expect(dialog.getByRole("alert")).toContainText("Build cache · Docker refused the prune")
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeEnabled()
  await expect(page.getByText(/Nothing was removed.*Docker refused the prune/)).toBeVisible()
  await expect(page.getByText(/^Reclaim .* completed$/)).toHaveCount(0)
})

test("progress: a cleanup that partly worked reports which category refused", async ({ page }) => {
  await mockDockerHost(page)
  await page.route("**/api/v1/docker/disk-usage", (route) =>
    route.fulfill({
      json: {
        ...DOCKER_DISK,
        buildCacheSize: 2 * 1024 ** 3,
        buildCache: { ...DOCKER_DISK.buildCache, reclaimable: 2 * 1024 ** 3 },
      },
    }),
  )
  await page.route("**/api/v1/docker/cleanup/preview", (route) =>
    route.fulfill({
      json: {
        categories: [
          {
            key: "build-cache",
            label: "Build cache",
            items: 48,
            reclaimable: 2 * 1024 ** 3,
            recommended: true,
            destroys: false,
            cost: "The next build recreates its cache",
            examples: [],
          },
        ],
      },
    }),
  )
  const held = await heldResponse(page, "/docker/cleanup", {
    reclaimed: 1024 ** 3,
    reports: [
      { kind: "images", spaceReclaimed: 1024 ** 3, items: ["old-image"] },
      {
        kind: "build-cache",
        spaceReclaimed: 0,
        items: [],
        error: "Docker refused the cache prune",
      },
    ],
  })
  await page.goto("/docker")
  await page.getByRole("button", { name: /^Reclaim / }).click()
  const dialog = page.getByRole("dialog", { name: /^Reclaim/ })
  await dialog.getByRole("button", { name: "Remove", exact: true }).click()
  await expect(progress(page)).toBeVisible()
  held.release()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText(/some parts did not run/)).toBeVisible()
  await expect(page.getByText(/build-cache: Docker refused the cache prune/)).toBeVisible()
  await expect(page.getByText(/^Reclaim .* completed$/)).toHaveCount(0)
})
