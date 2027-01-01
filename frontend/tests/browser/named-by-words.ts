import { expect, type Locator } from "@playwright/test"

/**
 * Holds every one of these controls to a name that says all the words it shows, in their order, so
 * a person who reads one off the screen and says it is understood (WCAG 2.5.3). A group of cards is
 * read whole: one among them with a shorter name of its own is the fault this is for.
 */
export async function expectNamedByItsWords(controls: Locator) {
  await expect(controls.first()).toBeVisible()
  const shown = await controls.evaluateAll((all) =>
    all.map((one) => (one as HTMLElement).innerText.match(/[\p{L}\p{N}]+/gu) ?? []),
  )
  for (const [at, words] of shown.entries()) {
    expect(words, "a control with no words of its own").not.toEqual([])
    await expect(controls.nth(at)).toHaveAccessibleName(new RegExp(words.join(".*?"), "isu"))
  }
}
