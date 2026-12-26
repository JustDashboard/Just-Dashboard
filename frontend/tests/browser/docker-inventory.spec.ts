import { expect, test } from "@playwright/test"
import { mockContainers } from "./docker-containers-fixture"
import { mockImages } from "./docker-images-fixture"
import { mockVolumes } from "./docker-volumes-fixture"
import { expectPressBox } from "./press-box"
import { mockStacks } from "./stacks-fixture"

test.use({ viewport: { width: 1366, height: 1024 }, hasTouch: true })

for (const [route, title, mock] of [
  ["containers", "Container", mockContainers],
  ["images", "Image", mockImages],
  ["stacks", "Stack", mockStacks],
  ["volumes", "Volume", mockVolumes],
] as const) {
  test(`selecting all and sorting ${route} have separate touch targets`, async ({ page }) => {
    await mock(page)
    await page.goto("/docker/" + route)
    const header = page.getByRole("columnheader")
    const choose = header.getByRole("checkbox", { name: /^Choose every/ })
    const sort = header.getByRole("button", { name: title, exact: true })
    await expectPressBox(choose)
    await expectPressBox(sort)
    await sort.tap()
    await expect(choose).not.toBeChecked()
    await expectPressBox(choose)
  })
}
