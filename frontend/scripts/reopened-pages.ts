import { chromium, type Browser, type Page } from "@playwright/test"
import { FRESH_MS } from "../src/lib/answers"
import { PAGES, type Measured } from "./page-loads-pages"

/**
 * Whether a page opened again ends up as the same page opened for the first time, when the server
 * has something new to say in between.
 *
 * A page is drawn from what it was told the last time while it asks again (`lib/answers.ts`), so
 * anything that copies its first answer and does not look again (a form's fields, a tab picked
 * for what there was) would keep the old one. This opens each page, leaves it, changes every
 * answer, opens it again, and compares what then stands on it with a tab that only ever saw the
 * changed answers.
 *
 *     bun scripts/reopened-pages.ts --base http://127.0.0.1:43117 [--only settings] [--text]
 *
 * Two changes are made, one at a time: every value that stood in one of the page's fields is
 * another value, and every yes is a no. `--text` compares the words on the page as well, which
 * also differ by the seconds that went by.
 */

const ELSEWHERE = "/account/sessions"

const args = process.argv.slice(2)
const option = (name: string) => {
  const at = args.indexOf(`--${name}`)
  return at < 0 ? undefined : args[at + 1]
}
const baseURL = option("base") ?? process.env.JD_BROWSER_BASE_URL ?? "http://127.0.0.1:43117"
const only = option("only")?.split(",")
const workers = Number(option("workers") ?? 2)
const text = args.includes("--text")

type Change = { values?: string[]; flip?: boolean }

declare global {
  interface Window {
    __change?: Change
    /** Addresses asked for and not answered since the page was opened. */
    __out?: Map<string, number>
  }
}

/** Changes the answers on their way into the page, once it is told how. */
function rewrite() {
  const send = window.fetch.bind(window)
  const out = (window.__out = new Map<string, number>())
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href)
    const name = url.pathname + url.search
    out.set(name, (out.get(name) ?? 0) + 1)
    try {
      return await answer(url, input, init)
    } finally {
      out.set(name, out.get(name)! - 1)
    }
  }
  const answer = async (url: URL, input: RequestInfo | URL, init?: RequestInit) => {
    const res = await send(input, init)
    const change = window.__change
    // Late enough for what is remembered to be drawn, and soon enough not to be waited for.
    await new Promise((done) => setTimeout(done, 150))
    if (!change || !res.ok || !url.pathname.startsWith("/api/v1") || /\/auth\//.test(url.pathname))
      return res
    const values = new Set(change.values ?? [])
    const turned = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(turned)
      if (value && typeof value === "object")
        return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, turned(one)]))
      if (typeof value === "boolean") return change.flip ? !value : value
      if (typeof value === "number") return values.has(String(value)) ? value + 1 : value
      if (typeof value === "string") return values.has(value) ? `${value}2` : value
      return value
    }
    const body = await res.text()
    try {
      const said = JSON.stringify(turned(JSON.parse(body)))
      return new Response(said, { status: res.status, headers: res.headers })
    } catch {
      return new Response(body, { status: res.status, headers: res.headers })
    }
  }
}

const standing = (page: Page, text: boolean) =>
  page.evaluate((text) => {
    const pane = document.querySelector<HTMLElement>("[data-workspace-shell-scroll]")
    if (!pane) return ["no page"]
    const fields = [
      ...pane.querySelectorAll<HTMLInputElement>(
        "input, textarea, select, [role=switch], [role=checkbox], [role=radio], [role=combobox], [role=tab]",
      ),
    ].map((field) => {
      const name = field.getAttribute("aria-label") ?? field.id.replace(/[_:«»]?r_?\w+[_:«»]?/g, "")
      const said = field.value || field.innerText || ""
      const on = field.getAttribute("aria-checked") ?? field.getAttribute("aria-selected") ?? ""
      return `${field.tagName.toLowerCase()} ${name}: ${said} ${on}${field.checked ? " checked" : ""}${field.disabled ? " disabled" : ""}`
    })
    return text ? [...fields, ...pane.innerText.split("\n").filter(Boolean)] : fields
  }, text)

/** Waits until the page is the one asked for and has nothing on its way, for three looks. */
async function rest(page: Page, path: string) {
  let quiet = 0
  const until = Date.now() + 30_000
  while (quiet < 3 && Date.now() < until) {
    await new Promise((done) => setTimeout(done, 120))
    const busy = await page.evaluate(
      (path) =>
        location.pathname !== path ||
        !document.querySelector("[data-workspace-shell-scroll] [data-slot=page]") ||
        document.querySelector("[data-workspace-shell-scroll] [data-slot=skeleton]") !== null ||
        [...(window.__out ?? [])].some(([name, out]) => out > 0 && name.startsWith("/api/v1")),
      path.split("?")[0],
    )
    quiet = busy ? 0 : quiet + 1
  }
}

const go = (page: Page, to: string) =>
  page.evaluate((to) => {
    ;(window as unknown as { next: { router: { push: (to: string) => void } } }).next.router.push(
      to,
    )
  }, to)

const tell = (page: Page, change?: Change) =>
  page.evaluate((change) => void (window.__change = change), change)

async function open(browser: Browser, { mock }: Measured) {
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  // A page that is slow to load on a busy machine is not one that kept something.
  page.setDefaultNavigationTimeout(120_000)
  await page.addInitScript(rewrite)
  await mock(page)
  await page.goto(ELSEWHERE)
  await rest(page, ELSEWHERE)
  return page
}

const failed = (error: unknown) =>
  `  not compared: ${error instanceof Error ? error.message.split("\n")[0] : error}`

async function check(browser: Browser, one: Measured) {
  const found: string[] = []
  const [again, fresh] = await Promise.all([open(browser, one), open(browser, one)])
  try {
    await go(again, one.path)
    await rest(again, one.path)
    const fields = await again.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLInputElement>(
          "[data-workspace-shell-scroll] :is(input, textarea, select)",
        ),
      ].flatMap((field) => [field.value, ...field.value.split(/[\n,]\s*/)]),
    )
    const values = [...new Set(fields)].filter((value) => value !== "" && value !== "on")
    for (const [what, change] of [
      ["values", { values }],
      ["yes and no", { flip: true }],
    ] as const) {
      const [second, first] = await Promise.all([
        (async () => {
          // The page as it was, so each change starts from the same memory.
          await go(again, ELSEWHERE)
          await rest(again, ELSEWHERE)
          await tell(again)
          await go(again, one.path)
          await rest(again, one.path)
          await go(again, ELSEWHERE)
          await rest(again, ELSEWHERE)
          // An answer that has only just landed is not asked for again, and would say nothing new.
          await again.waitForTimeout(FRESH_MS)
          await tell(again, change)
          await go(again, one.path)
          await rest(again, one.path)
          return standing(again, text)
        })(),
        (async () => {
          await fresh.goto(ELSEWHERE)
          await rest(fresh, ELSEWHERE)
          await tell(fresh, change)
          await go(fresh, one.path)
          await rest(fresh, one.path)
          return standing(fresh, text)
        })(),
      ])
      const missing = first.filter((line) => !second.includes(line))
      const extra = second.filter((line) => !first.includes(line))
      if (missing.length + extra.length > 0)
        found.push(
          `  ${what} changed:`,
          ...missing.slice(0, 12).map((line) => `    first time: ${line}`),
          ...extra.slice(0, 12).map((line) => `    again:      ${line}`),
        )
    }
  } catch (error) {
    found.push(failed(error))
  } finally {
    await again.context().close()
    await fresh.context().close()
  }
  return found
}

const queue = PAGES.filter(({ path }) => !only || only.some((part) => path.includes(part)))
const browser = await chromium.launch()
let different = 0
await Promise.all(
  Array.from({ length: workers }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const found = await check(browser, next).catch((error) => [failed(error)])
      if (found.length > 0) different++
      console.log([`${found.length > 0 ? "✗" : "✓"} ${next.path}`, ...found].join("\n"))
    }
  }),
)
await browser.close()
process.exit(different > 0 ? 1 : 0)
