import { expect, type Page, type Route } from "@playwright/test"
import { ANSWERS_CHANNEL, FRESH_MS } from "../../src/lib/answers"

/**
 * A page that is left and opened again: it is drawn with what its reads said before, until the
 * server has answered them anew. These hold that answer back, so a test can look at the page and
 * press on it in between.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a fixture's answer, whatever its shape
export type Answer = any

/** On a machine with other work, opening a page can take longer than a check's five seconds. */
export const slowly = expect.configure({ timeout: 25_000 })

export async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ json: body, status })
}

/** What a server says when it cannot answer, under a code of its own. */
export const INTERNAL = { error: { code: "internal", message: "The store did not answer." } }

/** Goes to another page without loading it, as a link does. */
export const open = (page: Page, path: string) =>
  page.evaluate((path) => {
    ;(window as unknown as { next: { router: { push: (to: string) => void } } }).next.router.push(
      path,
    )
  }, path)

/** Leaves the page until its answers are old enough to be asked for again. */
export async function leave(page: Page, elsewhere = "/account/sessions") {
  await open(page, elsewhere)
  await slowly(page).toHaveURL(new RegExp(`${elsewhere}$`))
  // Counted from here: a page that is still open may have read it again a moment ago.
  await page.waitForTimeout(FRESH_MS)
}

/** Answers a read with this from here on, once what it returns has been called. */
export async function holdRead(page: Page, read: string, body: unknown, status = 200) {
  let answer = () => {}
  const held = new Promise<void>((done) => (answer = done))
  await page.route(
    ({ pathname }) => pathname === `/api/v1${read}`,
    async (route) => {
      if (route.request().method() !== "GET") return route.fallback()
      await held
      await json(route, body, status)
    },
  )
  return answer
}

/** Lets a read say something else from here on. It is held back until what this returns is called. */
export async function changeRead(page: Page, read: string, change: (answer: Answer) => void) {
  const said = await page.evaluate((url) => fetch(url).then((res) => res.json()), `/api/v1${read}`)
  change(said)
  return holdRead(page, read, said)
}

/** The same, for a page that is left and opened again. */
export async function leaveAndChange(
  page: Page,
  read: string,
  change: (answer: Answer) => void,
  elsewhere?: string,
) {
  await leave(page, elsewhere)
  return changeRead(page, read, change)
}

/** Lets every read with a round of its own ask at once, as coming back to the tab does. */
export const nextRound = (page: Page) =>
  page.evaluate(() => void document.dispatchEvent(new Event("visibilitychange")))

/** Tell this page that another tab completed a write. */
export async function changedElsewhere(page: Page, changed: string) {
  await page.evaluate(
    ({ name, changed }) => {
      const channel = new BroadcastChannel(name)
      channel.postMessage({ changed })
      channel.close()
    },
    { name: ANSWERS_CHANNEL, changed },
  )
}

/** What a mounted page does between another tab's write and its replacement read. */
export async function duringRefresh(page: Page, read: string, inspect: () => Promise<void>) {
  const path = `**/api/v1${read}`
  const gate = Promise.withResolvers<void>()
  let waiting = false
  const pause = async (route: Route) => {
    if (route.request().method() === "GET") {
      waiting = true
      await gate.promise
    }
    await route.fallback()
  }
  await page.route(path, pause)
  try {
    await changedElsewhere(page, "/docker/networks/prune")
    await expect.poll(() => waiting).toBe(true)
    await inspect()
  } finally {
    gate.resolve()
    await page.unroute(path, pause)
  }
}
