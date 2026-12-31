import { expect, test, type Page } from "@playwright/test"
import { mockContainerPage, N8N } from "./container-page-fixture"
import { mockImages } from "./docker-images-fixture"
import { mockNetworkPage } from "./docker-network-page-fixture"
import { mockVolumeFiles } from "./docker-volume-files-fixture"
import { mockJobs } from "./docker-volume-page-fixture"
import { mockVolumes } from "./docker-volumes-fixture"
import { mockGitHubRepo } from "./github-repo-fixture"
import { expectPressBox } from "./press-box"
import { risen } from "./risen"
import { mockIntrusion } from "./security-intrusion-fixture"
import { mockStackDetail, STACK } from "./stack-detail-fixture"

test.use({ hasTouch: true, viewport: { width: 568, height: 320 } })

test("enlarged text keeps the container mark separate and the selected view readable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 770 })
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${N8N}`)
  const picker = page.locator("[data-slot=page-view-picker]")
  await expect(picker).toBeVisible()
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"))
  await risen(page)
  const name = picker.getByText("Overview", { exact: true })
  await expect(name).toBeVisible()
  expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  const identity = page.locator("[data-slot=host-identity]")
  // The product mark may sit inside a separate live-state wrapper. The name
  // stands beside it, or on a line of its own under it when it is this large.
  expect(
    await identity.evaluate((el) => {
      const mark = el.firstElementChild!
      const title = mark.nextElementSibling!.getBoundingClientRect()
      return [...mark.querySelectorAll("*")].every((node) => {
        const box = node.getBoundingClientRect()
        return box.right <= title.left || box.bottom <= title.top
      })
    }),
  ).toBe(true)
  const focus = page.getByRole("button", { name: "Focus", exact: true })
  await expectPressBox(picker)
  await expectPressBox(focus)
  await focus.tap()
  await page.getByRole("button", { name: "Exit focus" }).tap()
  await expect(focus).toBeVisible()
})

async function volume(page: Page) {
  await mockVolumes(page)
  await mockJobs(page)
  await mockVolumeFiles(page)
}

for (const [url, mock] of [
  [`/docker/containers/${N8N}`, mockContainerPage],
  [`/docker/images/${"a1".repeat(32)}`, mockImages],
  ["/docker/networks/shop_backend", mockNetworkPage],
  [`/docker/stacks/${STACK}`, mockStackDetail],
  ["/docker/volumes/shop_uploads", volume],
  ["/github/northwind/api?account=1", mockGitHubRepo],
  ["/security/intrusion/jails/sshd", mockIntrusion],
] as const) {
  test(`a short phone keeps the reading and Back in view at ${url}`, async ({ page }) => {
    await mock(page)
    await page.goto(url)
    const back = page.locator("[data-slot=page-context]").getByRole("link")
    const reading = page.locator("[data-page-views] > [role=tabpanel]:visible").first()
    await expect(reading).toBeVisible()
    await risen(page)
    const box = (await reading.boundingBox())!
    // What can be read now, before either the page or the pane has scrolled.
    expect(Math.min(box.height, 320 - box.y)).toBeGreaterThanOrEqual(96)
    await expect(back).toHaveAccessibleName(/\S/)
    await expectPressBox(back)
    // A link in the last line of facts can extend into the picker.
    await expectPressBox(page.locator("[data-slot=page-view-picker]").first())
    const mounted = await reading.elementHandle()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(back.locator("span")).toBeInViewport()
    await expect
      .poll(() => back.locator("span").evaluate((el) => el.getBoundingClientRect().width))
      .toBeGreaterThan(12)
    expect(await reading.evaluate((node, previous) => node === previous, mounted)).toBe(true)
  })
}
