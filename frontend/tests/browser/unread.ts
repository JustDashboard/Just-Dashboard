import type { Page } from "@playwright/test"

/** The title of the error screens (`components/standalone-state.tsx`). */
const ERROR_SCREEN = "The dashboard couldn’t display this page"

/**
 * What stands on the page where its content should: the error screen, the page for an address
 * nothing answers, and every part whose read failed, each by its headline.
 *
 * A fixture that leaves an answer out does this to a page without a sound, and a rule read from
 * such a page says nothing of the page: twelve routes of the accessibility gate were the error
 * screen, all of them passing, until 31 Dec 2026.
 */
export const unread = (page: Page) =>
  page.evaluate((errorScreen) => {
    const said = (element: Element | null | undefined) =>
      element?.textContent?.replace(/\s+/g, " ").trim() ?? ""
    const drawn = (selector: string) =>
      [...document.querySelectorAll(selector)].filter((element) => element.checkVisibility())
    return [
      ...drawn("h1")
        .map(said)
        .filter((title) => title === errorScreen),
      ...drawn("[data-kind=missing-page]").map(() => "Page not found"),
      // A read the server refused for now ("throttled") is drawn on purpose, and by few.
      ...drawn("[data-slot=error-state]:is([data-kind=failed], [data-kind=missing])").map(
        (part) => said(part.querySelector("p")) || said(part),
      ),
    ].sort()
  }, ERROR_SCREEN)

/** Every error screen the page draws from now on, whichever page a test walks to. */
export function errorScreens(page: Page): string[] {
  const drawn: string[] = []
  page.on("console", (message) => {
    // What each boundary says beside its screen (`error.tsx`, `global-error.tsx`).
    if (
      message.type() !== "error" ||
      !/^(dashboard render|page render|root layout) failed/.test(message.text())
    )
      return
    drawn.push(`${new URL(page.url()).pathname}: ${message.text().split("\n")[0]}`)
  })
  return drawn
}
