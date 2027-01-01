import { expect, type Page } from "@playwright/test"

/**
 * The server has forgotten one of the page's files, as an update does to every one a tab left open
 * still asks for. The file is known by words only it holds. Returns what puts it back.
 */
export async function forgetCode(page: Page, words: string) {
  let gone = true
  let asked = 0
  let last = 0
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    if (!gone) return route.continue()
    const answer = await route.fetch()
    if (!(await answer.text()).includes(words)) return route.fulfill({ response: answer })
    asked++
    last = Date.now()
    return route.fulfill({ status: 404, body: "" })
  })
  return {
    asked: () => asked,
    /** Every attempt is over. The bundler makes a second one itself, up to 0.6 s after the first. */
    givenUp: () => expect.poll(() => Date.now() - last, { timeout: 15_000 }).toBeGreaterThan(1500),
    back: () => {
      gone = false
    },
  }
}
