import { expect, test, type Locator } from "@playwright/test"
import { N8N, mockContainerPage } from "./container-page-fixture"

/**
 * The dialog's box once it has opened. It zooms in as it opens, and a box read
 * during that is a fraction of a pixel short of every later one.
 */
async function opened(dialog: Locator) {
  await dialog.evaluate((el) =>
    Promise.all(
      el
        .getAnimations({ subtree: true })
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished),
    ),
  )
  return dialog.boundingBox()
}

/**
 * The Limits dialog on a container's Usage tab: each field opens holding the
 * limit as it stands, and emptying one lifts that limit (`-1`), which Docker's
 * update has no other way to say.
 */

test("Limits opens holding each limit, and an emptied field lifts it", async ({ page }) => {
  await mockContainerPage(page)
  const sent: unknown[] = []
  await page.route(`**/api/v1/docker/containers/${N8N}/resources`, async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ warnings: [] }),
    })
  })
  await page.goto(`/docker/containers/${N8N}?tab=usage`)

  await page.getByRole("button", { name: "Change limits" }).click()
  const dialog = page.getByRole("dialog", { name: "Limits" })
  await expect(dialog.locator("[data-slot=dialog-subject]")).toHaveText("automations-n8n-1")
  const memory = dialog.getByRole("textbox", { name: /Memory in MiB/ })
  const cpus = dialog.getByRole("textbox", { name: /Processor in cores/ })
  await expect(memory).toHaveValue("2048")
  await expect(cpus).toHaveValue("2")
  await expect(dialog.getByText("Now 2.0 GB")).toBeVisible()
  // Nothing differs from how it opened, so there is nothing to apply.
  await expect(dialog.getByRole("button", { name: "Apply" })).toBeDisabled()

  const before = await opened(dialog)
  await memory.fill("")
  await expect(memory).toHaveAttribute("placeholder", "No limit")
  await expect(dialog.getByText("Lifts the limit of 2.0 GB")).toBeVisible()
  // The line changes its words, not the dialog's height.
  expect((await dialog.boundingBox())?.height).toBe(before?.height)

  await dialog.getByRole("button", { name: "Apply" }).click()
  await expect(dialog).toHaveCount(0)
  expect(sent).toEqual([{ memoryMb: -1 }])

  // Opened again, it starts from the limits as they stand, and both lift.
  await page.getByRole("button", { name: "Change limits" }).click()
  await expect(memory).toHaveValue("2048")
  await memory.fill("")
  await cpus.fill("")
  await expect(dialog.getByText("Lifts the limit of 2 cores")).toBeVisible()
  await dialog.getByRole("button", { name: "Apply" }).click()
  await expect(dialog).toHaveCount(0)
  expect(sent).toEqual([{ memoryMb: -1 }, { memoryMb: -1, cpus: -1 }])
})

test("Limits says on the field why it cannot apply, and never reads a bad number as none", async ({
  page,
}) => {
  await mockContainerPage(page)
  const sent: unknown[] = []
  await page.route(`**/api/v1/docker/containers/${N8N}/resources`, async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ warnings: [] }),
    })
  })
  await page.goto(`/docker/containers/${N8N}?tab=usage`)
  await page.getByRole("button", { name: "Change limits" }).click()
  const dialog = page.getByRole("dialog", { name: "Limits" })
  const memory = dialog.getByRole("textbox", { name: /Memory in MiB/ })
  const cpus = dialog.getByRole("textbox", { name: /Processor in cores/ })
  const apply = dialog.getByRole("button", { name: "Apply" })
  const before = await opened(dialog)

  // Something that is not a number is said to be so, not taken as emptied
  // (which would lift the limit).
  await memory.fill("2g")
  await expect(dialog.getByText("A whole number of MiB")).toBeVisible()
  await expect(dialog.getByText(/Lifts the limit/)).toHaveCount(0)
  await expect(memory).toHaveAttribute("aria-invalid", "true")
  await expect(apply).toBeDisabled()
  // Under what Docker takes, said before Docker refuses it.
  await memory.fill("4")
  await expect(dialog.getByText("At least 6 MiB")).toBeVisible()
  await cpus.fill("0")
  await expect(dialog.getByText("A number of cores above 0")).toBeVisible()
  await expect(apply).toBeDisabled()
  // More than the server has, which Docker refuses, once a reading has said it.
  await cpus.fill("16")
  await expect(dialog.getByText("At most 8 cores, the server's count")).toBeVisible()
  await expect(apply).toBeDisabled()
  // The error takes the hint's line: the dialog keeps its height.
  expect((await dialog.boundingBox())?.height).toBe(before?.height)

  await memory.fill("1024")
  await cpus.fill("0.5")
  await expect(dialog.getByText("Now 2.0 GB")).toBeVisible()
  await apply.click()
  await expect(dialog).toHaveCount(0)
  expect(sent).toEqual([{ memoryMb: 1024, cpus: 0.5 }])
})
