import { expect, type Locator } from "@playwright/test"

/** Check with fixture data and a private clipboard stub. No sample reaches the system clipboard. */
export async function checkCredentialResult(dialog: Locator, label: string, sample: string) {
  const page = dialog.page()
  const copy = dialog.getByRole("button", { name: "Copy " + label, exact: true })
  await page.evaluate((expected) => {
    let tries = 0
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        async writeText(value: string) {
          if (!tries++) throw new Error("Clipboard unavailable")
          if (!value.includes(expected)) throw new Error("Wrong fixture")
        },
      },
    })
  }, sample)
  await copy.press("Enter")
  const refusal = dialog.getByRole("alert").filter({ hasText: "Could not copy" })
  await expect(refusal).toContainText("Select the text and copy it by hand.")
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "Could not copy" }),
  ).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await copy.press("Space")
  await expect(copy).toHaveText("Copied")
  await expect(refusal).toHaveCount(0)

  const stay = dialog.getByRole("button", { name: "Go back" })
  await page.keyboard.press("Escape")
  await expect(stay).toBeFocused()
  await stay.click()
  await page.mouse.click(4, 4)
  await expect(stay).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(stay).toHaveCount(0)
  await expect(copy).toBeVisible()
  expect(
    await page.evaluate(
      (value) =>
        [
          location.href,
          JSON.stringify(history.state),
          JSON.stringify(sessionStorage),
          JSON.stringify(localStorage),
        ].some((s) => s?.includes(value)),
      sample,
    ),
  ).toBe(false)
}
