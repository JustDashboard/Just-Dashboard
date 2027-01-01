import { expect, test, type Page } from "@playwright/test"
import { changeRead, nextRound, slowly } from "./instant-fixture"
import { mockSystemUsers } from "./system-users-fixture"

/**
 * The server answers while somebody is still at it: in the middle of a word. What
 * they typed stays as they typed it (`lib/edits.ts`, `hooks/use-edits.ts`).
 */

const saveBar = (page: Page) => page.getByRole("region", { name: "Save changes" })

test("a field that passes through what it began from says what is typed in it", async ({
  page,
}) => {
  await mockSystemUsers(page)
  await page.goto("/system-users/user/ion?tab=settings")
  const most = page.locator("#aging-max")
  await slowly(most).toHaveValue("180")
  await most.press("End")
  await most.press("2")
  await expect(most).toHaveValue("1802")
  ;(
    await changeRead(page, "/system-users/ion", (user) => {
      user.aging.maxDays = 90
      user.aging.warnDays = 11
    })
  )()
  await nextRound(page)
  await slowly(page.locator("#aging-warn")).toHaveValue("11")
  await most.press("Backspace")
  await expect(most).toHaveValue("180")
  await most.press("5")
  await expect(most).toHaveValue("1805")
  await expect(saveBar(page)).toContainText("1 unsaved change")
  // Put back and left, it is no change any more and says what was saved meanwhile.
  await most.press("Backspace")
  await slowly(saveBar(page)).toHaveCount(0)
  await expect(most).toHaveValue("180")
  await most.blur()
  await expect(most).toHaveValue("90")
})
