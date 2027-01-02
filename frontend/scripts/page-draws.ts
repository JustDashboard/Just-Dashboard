import { chromium, type Browser } from "@playwright/test"
import { readFile, writeFile } from "node:fs/promises"
import { PAGES, type Measured } from "./page-loads-pages"

/**
 * What a page that is only being looked at goes on drawing: how often React committed in
 * `--seconds` (20), and how many components it ran for it, once the page had come to rest.
 *
 *     bun scripts/page-draws.ts --base http://127.0.0.1:43117 --only docker,deploy --out after.json
 *     bun scripts/page-draws.ts --compare before.json after.json
 *
 * The fixtures answer the same thing every time, so what is drawn is what a poll costs when
 * nothing on the server has changed. A count, and so the same on a busy machine as on a quiet one,
 * as long as the polls keep their pace.
 */

type Drawn = { path: string; commits: number; components: number }

declare global {
  interface Window {
    __drawn?: { commits: number; components: number }
  }
}

const args = process.argv.slice(2)
const option = (name: string) => {
  const at = args.indexOf(`--${name}`)
  return at < 0 ? undefined : args[at + 1]
}
const baseURL = option("base") ?? process.env.JD_BROWSER_BASE_URL ?? "http://127.0.0.1:43117"
const seconds = Number(option("seconds") ?? 20)
const workers = Number(option("workers") ?? 4)
const only = option("only")?.split(",")

/** Stands where React's developer tools would, which React tells of every commit. */
function count() {
  type Fiber = {
    tag: number
    flags: number
    child: Fiber | null
    sibling: Fiber | null
    alternate: Fiber | null
  }
  const drawn = (window.__drawn = { commits: 0, components: 0 })
  const PERFORMED_WORK = 1
  // Function, class, forwardRef and memo components: what an app's own code runs in.
  const own = new Set([0, 1, 11, 14, 15])
  const walk = (fiber: Fiber, before: Fiber | null) => {
    if (own.has(fiber.tag) && fiber.flags & PERFORMED_WORK) drawn.components++
    // The same first child as before: nothing under it was looked at.
    if (before && fiber.child === before.child) return
    for (let child = fiber.child; child; child = child.sibling) walk(child, child.alternate)
  }
  const hook = {
    renderers: new Map(),
    supportsFiber: true,
    inject: () => 1,
    onCommitFiberRoot: (_: number, root: { current: Fiber }) => {
      drawn.commits++
      walk(root.current, root.current.alternate)
    },
    onPostCommitFiberRoot: () => {},
    onCommitFiberUnmount: () => {},
  }
  Object.assign(window, { __REACT_DEVTOOLS_GLOBAL_HOOK__: hook })
}

async function measure(browser: Browser, { path, mock }: Measured): Promise<Drawn> {
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  try {
    await page.addInitScript(count)
    await mock(page)
    await page.goto(path)
    await page.waitForFunction(
      () =>
        document.querySelector("[data-workspace-shell-scroll] [data-slot=page]") &&
        !document.querySelector("[data-workspace-shell-scroll] [data-slot=skeleton]"),
      undefined,
      { timeout: 60_000 },
    )
    // What rises and counts up on arrival is over.
    await new Promise((done) => setTimeout(done, 3000))
    const start = await page.evaluate(() => ({ ...window.__drawn! }))
    await new Promise((done) => setTimeout(done, seconds * 1000))
    const end = await page.evaluate(() => ({ ...window.__drawn! }))
    return {
      path,
      commits: end.commits - start.commits,
      components: end.components - start.components,
    }
  } finally {
    await context.close()
  }
}

const reportOf = async (file: string) => JSON.parse(await readFile(file, "utf8")) as Drawn[]

if (args.includes("--compare")) {
  const [before, after] = await Promise.all(args.slice(args.indexOf("--compare") + 1).map(reportOf))
  console.log("| Page | Commits | Components drawn |\n| --- | --- | --- |")
  const total = [0, 0, 0, 0]
  for (const was of before) {
    const now = after.find((one) => one.path === was.path)
    if (!now) continue
    const row = [was.commits, now.commits, was.components, now.components]
    row.forEach((figure, i) => (total[i] += figure))
    console.log(`| \`${was.path}\` | ${row[0]} → ${row[1]} | ${row[2]} → ${row[3]} |`)
  }
  console.log(`| **All** | **${total[0]} → ${total[1]}** | **${total[2]} → ${total[3]}** |`)
} else {
  const queue = PAGES.filter(({ path }) => !only || only.some((part) => path.includes(part)))
  const browser = await chromium.launch()
  const drawn: Drawn[] = []
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { path } = next
        const one = await measure(browser, next).catch((error) =>
          console.error(`✗ ${path}: ${error instanceof Error ? error.message.split("\n")[0] : ""}`),
        )
        if (!one) continue
        drawn.push(one)
        console.error(`✓ ${path}: ${one.commits} commits, ${one.components} components`)
      }
    }),
  )
  const out = option("out")
  if (out) await writeFile(out, JSON.stringify(drawn, null, 1))
}
process.exit()
