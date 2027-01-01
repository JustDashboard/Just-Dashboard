import { expect, type Page } from "@playwright/test"

/** The title of the error screens (`components/standalone-state.tsx`). */
const ERROR_SCREEN = "The dashboard couldn’t display this page"

/**
 * What stands on the page where its content should: the error screen, the page for an address
 * nothing answers, and every part whose read failed, each by its headline. A part that words its
 * failure in its own place is known by what it offers, Try again, and a fixture that answers a read
 * with "Not mocked" by those words, wherever the page repeats them.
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
      ...drawn("main button")
        .filter((button) => said(button) === "Try again")
        .filter((button) => !button.closest("[data-slot=error-state]"))
        .map((button) => `Try again after ${said(button.parentElement?.parentElement)}`),
      ...drawn("main :is(p, span, div)")
        .filter((element) =>
          [...element.childNodes].some(
            (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.includes("Not mocked"),
          ),
        )
        .map(said),
    ].sort()
  }, ERROR_SCREEN)

/**
 * What holds the place of content that has not come: a bone, a part that says it is busy, words lit
 * because something is under way. Those are a wait when they end in an ellipsis ("Reading the
 * rules…"); without one they name a step that runs, which is a deployment's content.
 */
const PLACEHOLDERS = "[data-slot=skeleton], [aria-busy=true], [data-slot=text-shimmer]"

/**
 * What still stands for content that has not come, each by the part it stands in. A page at rest
 * has none: a fixture that leaves an answer out keeps them there, and a rule read from a bone says
 * nothing of what will take its place. A page without a word is one of them: it is the splash, or
 * the shell before its page's code has come, and has no bone to say so.
 */
export const waiting = (page: Page) =>
  page.evaluate((placeholders) => {
    const said = (text: string | null | undefined) => text?.replace(/\s+/g, " ").trim() ?? ""
    const named = (element: Element) =>
      said(element.getAttribute("aria-label")) ||
      said(document.getElementById(element.getAttribute("aria-labelledby") ?? "")?.textContent)
    const drawn = [...document.querySelectorAll(placeholders)].filter((element) => {
      const box = element.getBoundingClientRect()
      return (
        // The bones in a busy part speak for it.
        !element.querySelector(placeholders) &&
        (!element.matches("[data-slot=text-shimmer]") || said(element.textContent).endsWith("…")) &&
        box.width > 0 &&
        box.height > 0 &&
        element.checkVisibility({ visibilityProperty: true })
      )
    })
    const parts = drawn.map((element) => {
      const words = element.matches("[data-slot=text-shimmer]") ? said(element.textContent) : ""
      let holder: Element | null = element
      while (holder && !named(holder)) holder = holder.parentElement
      return `${words ? `“${words}”` : "A placeholder"} in ${holder ? named(holder) : "the page"}`
    })
    const main = document.querySelector<HTMLElement>("main")
    if (parts.length === 0 && main && !said(main.innerText)) return ["Nothing on the page"]
    return [...new Set(parts)].sort()
  }, PLACEHOLDERS)

type Walked = Window & { walked?: Map<Element, number> }

/**
 * Brings the last placeholder outside the window into it. A part further down asks for its content
 * when the reader comes near (`hooks/use-near-viewport.ts`), and stands empty for as long as nobody
 * does: the Overview's list of services, under the fold, was read as four bones until 1 Jan 2027.
 */
const goToWaiting = (page: Page) =>
  page.evaluate((placeholders) => {
    const below = [...document.querySelectorAll(placeholders)]
      .filter((element) => element.checkVisibility({ visibilityProperty: true }))
      .findLast((element) => {
        const box = element.getBoundingClientRect()
        return box.height > 0 && (box.top >= innerHeight || box.bottom <= 0)
      })
    if (!below) return
    const walked = ((window as Walked).walked ??= new Map())
    for (let at = below.parentElement; at; at = at.parentElement)
      if (!walked.has(at)) walked.set(at, at.scrollTop)
    below.scrollIntoView({ block: "center" })
  }, PLACEHOLDERS)

/** Waits until nothing stands for content that has not come, and leaves the page where it was. */
export async function arrived(page: Page, timeout: number) {
  await expect
    .poll(
      async () => {
        const left = await waiting(page)
        if (left.length > 0) await goToWaiting(page)
        return left
      },
      { timeout },
    )
    .toEqual([])
    .catch(() => undefined)
  await page.evaluate(() => {
    for (const [element, top] of (window as Walked).walked ?? []) element.scrollTop = top
  })
}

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
