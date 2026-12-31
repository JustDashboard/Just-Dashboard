/*
  What each route sends to a browser and what it goes on doing once it is still.

    bun run build && bun run start --hostname 127.0.0.1 --port 43117
    bun scripts/page-weight.ts                      # every route
    bun scripts/page-weight.ts --only '^docker'     # some of them
    bun scripts/page-weight.ts --compare before.json

  Every route of the accessibility gate (`tests/browser/every-route.ts`) is
  opened with its fixture in a browser that holds nothing yet, left alone until
  its reads have landed, and then watched while nobody touches it, with the
  server's figures arriving every two seconds as they do in the real thing.

  The columns are counts, not seconds, so they read the same on a busy machine
  and on a quiet one:

    js, css, font  bytes asked for by the time the page is at rest, gzipped as
                   the proxy sends them, then unpacked as the browser parses them
    files          how many files of those three kinds, `api` how many reads,
                   and `route` how many pages Next asked its own server about
    landing        times React changed the page on its way to rest
    commits        times it did in the idle window
    drawn          components it called to do so
    moving         animations that never end, each one a frame every 16 ms
    asked          reads the idle page made
    script, style  milliseconds the page's own thread worked in that window,
                   which leaves out the time it waited for a core
    long           tasks over 50 ms by the clock: the one column a busy machine
                   makes worse
*/
import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { gzipSync } from "node:zlib"
import { mockProject } from "../tests/browser/deploy-fixture"
import { snapshot } from "../tests/browser/host-fixture"
import { ROUTES } from "../tests/browser/every-route"
import { mockGitHubPage } from "../tests/browser/github-fixture"
import { mockGitHubRepo } from "../tests/browser/github-repo-fixture"

// The pages the gate leaves to their own specs.
const PAGES: typeof ROUTES = [
  ...ROUTES,
  ["github", "/github", (page) => mockGitHubPage(page)],
  ["github__owner__repo", "/github/northwind/api?account=1", (page) => mockGitHubRepo(page)],
  ["deploy__id__vulnerabilities", "/deploy/7/vulnerabilities", (page) => mockProject(page)],
]

type Weight = { files: number; gzip: number; bytes: number }

export type Row = {
  name: string
  url: string
  js: Weight
  css: Weight
  font: Weight
  api: number
  route: number
  landing: number
  commits: number
  drawn: number
  top: [string, number][]
  moving: number
  asked: number
  long: number
  longMs: number
  scriptMs: number
  styleMs: number
  error?: string
}

function flag(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`)
  return at === -1 ? fallback : (process.argv[at + 1] ?? fallback)
}

const baseURL = process.env.JD_BROWSER_BASE_URL ?? "http://127.0.0.1:43117"
const only = new RegExp(flag("only", "."))
const idleMs = Number(flag("idle", "30")) * 1000
const workers = Number(flag("workers", "4"))
const out = flag("out", "")
const compare = flag("compare", "")
const buildDir = resolve(import.meta.dirname, "..", process.env.JD_DIST ?? ".next", "static")

const weighed = new Map<string, { gzip: number; bytes: number }>()

/** A built file's own size, and its size as a proxy sends it. */
function weigh(url: string): { gzip: number; bytes: number } {
  const path = new URL(url).pathname
  let known = weighed.get(path)
  if (!known) {
    const name = decodeURIComponent(path)
    const file = name.startsWith("/_next/static/")
      ? resolve(buildDir, name.slice("/_next/static/".length))
      : resolve(import.meta.dirname, "../public", name.slice(1))
    const body = existsSync(file) ? readFileSync(file) : Buffer.alloc(0)
    // A font is packed already, and is sent as it is.
    known = {
      gzip: name.endsWith(".woff2") ? body.length : gzipSync(body, { level: 6 }).length,
      bytes: body.length,
    }
    weighed.set(path, known)
  }
  return known
}

function sum(urls: Iterable<string>): Weight {
  const total: Weight = { files: 0, gzip: 0, bytes: 0 }
  for (const url of urls) {
    const { gzip, bytes } = weigh(url)
    total.files++
    total.gzip += gzip
    total.bytes += bytes
  }
  return total
}

/**
 * Stands where React's developer tools would, which a production build reports
 * to as well, and counts what each commit drew. A component was called when
 * its fiber carries `PerformedWork`; a branch React left alone keeps the very
 * child it had, and is not walked.
 */
function countCommits() {
  type Fiber = {
    tag: number
    flags: number
    type: unknown
    child: Fiber | null
    sibling: Fiber | null
    alternate: Fiber | null
  }
  const seen = { commits: 0, drawn: 0, names: {} as Record<string, number> }
  // Function, class, forwardRef, memo and simple memo components.
  const called = new Set([0, 1, 11, 14, 15])
  const nameOf = (type: unknown): string => {
    const part = type as { displayName?: string; name?: string; render?: unknown; type?: unknown }
    return (
      part?.displayName ||
      part?.name ||
      (part?.render || part?.type ? nameOf(part.render ?? part.type) : "?")
    )
  }
  const count = (fiber: Fiber) => {
    if (!called.has(fiber.tag) || !(fiber.flags & 1)) return
    seen.drawn++
    const name = nameOf(fiber.type)
    seen.names[name] = (seen.names[name] ?? 0) + 1
  }
  const walk = (first: Fiber | null) => {
    for (let fiber = first; fiber; fiber = fiber.sibling) {
      count(fiber)
      if (!fiber.alternate || fiber.child !== fiber.alternate.child) walk(fiber.child)
    }
  }
  Object.assign(window, {
    __pageWeight: seen,
    __longTasks: [] as number[],
    __REACT_DEVTOOLS_GLOBAL_HOOK__: {
      supportsFiber: true,
      renderers: new Map(),
      checkDCE() {},
      inject: () => 1,
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      onCommitFiberRoot(_: number, root: { current: Fiber }) {
        seen.commits++
        walk(root.current)
      },
    },
  })
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        (window as unknown as { __longTasks: number[] }).__longTasks.push(entry.duration)
    }).observe({ type: "longtask" })
  } catch {
    // A browser without long tasks reports none.
  }
}

/** The server's figures on the metrics socket every two seconds, a little different each time. */
async function liveFigures(page: Page) {
  await page.routeWebSocket("**/api/v1/system/stream**", (socket) => {
    let beat = 0
    const send = () => {
      beat++
      const wave = Math.sin(beat / 3)
      socket.send(
        JSON.stringify({
          type: "metrics",
          data: {
            ...snapshot,
            ts: new Date().toISOString(),
            cpu: { ...snapshot.cpu, totalPercent: 23.4 + wave * 6 },
            memory: { ...snapshot.memory, usedPercent: 56.3 + wave },
          },
        }),
      )
    }
    send()
    const timer = setInterval(send, 2000)
    socket.onClose(() => clearInterval(timer))
  })
}

async function settle(page: Page) {
  // React has taken the page over: the server's own drawing of it has a `<main>` already.
  await page.waitForFunction(
    () => (window as unknown as { __pageWeight: { drawn: number } }).__pageWeight.drawn > 0,
    undefined,
    { timeout: 60_000 },
  )
  await page.locator("main, [data-slot=page]").first().waitFor({ timeout: 60_000 })
  // The splash is a `<main>` too.
  await page
    .getByText("Starting the dashboard")
    .first()
    .waitFor({ state: "detached", timeout: 60_000 })
    .catch(() => undefined)
  await page
    .waitForFunction(
      () =>
        ![...document.querySelectorAll("[data-slot=skeleton], [aria-busy=true]")].some((node) =>
          (node as HTMLElement).checkVisibility(),
        ),
      undefined,
      { timeout: 10_000 },
    )
    .catch(() => undefined)
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined)
  await page.waitForTimeout(1500)
}

type Counters = {
  commits: number
  drawn: number
  names: Record<string, number>
  long: number[]
}

function counters(page: Page): Promise<Counters> {
  return page.evaluate(() => {
    const own = window as unknown as {
      __pageWeight: { commits: number; drawn: number; names: Record<string, number> }
      __longTasks: number[]
    }
    return structuredClone({ ...own.__pageWeight, long: own.__longTasks })
  })
}

async function measure(browser: Browser, [name, url, mock]: (typeof ROUTES)[number]): Promise<Row> {
  const row: Row = {
    name,
    url,
    js: sum([]),
    css: sum([]),
    font: sum([]),
    api: 0,
    route: 0,
    landing: 0,
    commits: 0,
    drawn: 0,
    top: [],
    moving: 0,
    asked: 0,
    long: 0,
    longMs: 0,
    scriptMs: 0,
    styleMs: 0,
  }
  let context: BrowserContext | undefined
  try {
    context = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 900 },
      timezoneId: "UTC",
      locale: "en-US",
    })
    const page = await context.newPage()
    await page.addInitScript(countCommits)
    const files = { js: new Set<string>(), css: new Set<string>(), font: new Set<string>() }
    let api = 0
    let route = 0
    page.on("request", (request) => {
      const { pathname } = new URL(request.url())
      if (pathname.startsWith("/api/")) api++
      else if (request.headers()["rsc"]) route++
      else if (pathname.endsWith(".js")) files.js.add(request.url())
      else if (pathname.endsWith(".css")) files.css.add(request.url())
      else if (pathname.endsWith(".woff2")) files.font.add(request.url())
    })
    await mock(page)
    await liveFigures(page)
    if (!page.url().endsWith(url)) await page.goto(url, { waitUntil: "commit", timeout: 60_000 })
    await settle(page)
    row.js = sum(files.js)
    row.css = sum(files.css)
    row.font = sum(files.font)
    row.api = api
    row.route = route

    const cdp = await context.newCDPSession(page)
    await cdp.send("Performance.setTimeDomain", { timeDomain: "threadTicks" })
    await cdp.send("Performance.enable")
    const renderer = async () =>
      Object.fromEntries(
        (await cdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]),
      )
    const before = await counters(page)
    row.landing = before.commits
    const atRest = await renderer()
    row.moving = await page.evaluate(
      () =>
        document
          .getAnimations()
          .filter(
            (pass) =>
              pass.playState === "running" && pass.effect?.getTiming().iterations === Infinity,
          ).length,
    )
    await page.waitForTimeout(idleMs)
    const after = await counters(page)
    const later = await renderer()
    row.commits = after.commits - before.commits
    row.drawn = after.drawn - before.drawn
    row.top = Object.entries(after.names)
      .map(([part, times]): [string, number] => [part, times - (before.names[part] ?? 0)])
      .filter(([, times]) => times > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
    row.asked = api - row.api
    const long = after.long.slice(before.long.length)
    row.long = long.length
    row.longMs = Math.round(long.reduce((all, one) => all + one, 0))
    row.scriptMs = Math.round((later.ScriptDuration - atRest.ScriptDuration) * 1000)
    row.styleMs = Math.round(
      (later.RecalcStyleDuration +
        later.LayoutDuration -
        atRest.RecalcStyleDuration -
        atRest.LayoutDuration) *
        1000,
    )
  } catch (error) {
    row.error = String(error).split("\n")[0]
  } finally {
    await context?.close().catch(() => undefined)
  }
  return row
}

const kb = (bytes: number) => Math.round(bytes / 1024)

function print(rows: Row[], earlier: Map<string, Row>) {
  const was = (now: number, before: number | undefined) =>
    before === undefined || before === now ? `${now}` : `${now} (${before})`
  console.log(
    "| route | js gz KB | js KB | css gz KB | css KB | font KB | files | api | route | landing | commits | drawn | moving | asked | long | script ms | style ms |",
  )
  console.log("|---|" + "--:|".repeat(16))
  for (const row of rows) {
    const old = earlier.get(row.name)
    const cells = [
      was(kb(row.js.gzip), old && kb(old.js.gzip)),
      was(kb(row.js.bytes), old && kb(old.js.bytes)),
      was(kb(row.css.gzip), old && kb(old.css.gzip)),
      was(kb(row.css.bytes), old && kb(old.css.bytes)),
      was(kb(row.font.bytes), old && kb(old.font.bytes)),
      was(
        row.js.files + row.css.files + row.font.files,
        old && old.js.files + old.css.files + old.font.files,
      ),
      was(row.api, old?.api),
      was(row.route, old?.route),
      was(row.landing, old?.landing),
      was(row.commits, old?.commits),
      was(row.drawn, old?.drawn),
      was(row.moving, old?.moving),
      was(row.asked, old?.asked),
      was(row.long, old?.long),
      was(row.scriptMs, old?.scriptMs),
      was(row.styleMs, old?.styleMs),
    ]
    console.log(`| ${row.name}${row.error ? ` — ${row.error}` : ""} | ${cells.join(" | ")} |`)
  }
}

const queue = PAGES.filter(([name]) => only.test(name))
const rows: Row[] = []
const browser = await chromium.launch()
await Promise.all(
  Array.from({ length: Math.min(workers, queue.length) }, async () => {
    for (let route = queue.shift(); route; route = queue.shift()) {
      const row = await measure(browser, route)
      rows.push(row)
      console.error(
        `${rows.length}  ${row.name}  ${kb(row.js.gzip)} KB  ${row.commits} commits  ${row.drawn} drawn${row.error ? `  ${row.error}` : ""}`,
      )
    }
  }),
)
await browser.close()
rows.sort((a, b) => b.js.gzip - a.js.gzip)
if (out) writeFileSync(out, JSON.stringify(rows, null, 1))
const earlier: Row[] = compare ? JSON.parse(readFileSync(compare, "utf8")) : []
print(rows, new Map(earlier.map((row) => [row.name, row])))
// A fixture may still hold a timer for a page that is gone.
process.exit(0)
