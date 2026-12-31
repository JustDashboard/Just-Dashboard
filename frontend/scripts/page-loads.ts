import { chromium, type Browser, type Page } from "@playwright/test"
import { readFile, writeFile } from "node:fs/promises"
import { loadavg } from "node:os"
import { resolve } from "node:path"
import { PAGES, type Measured } from "./page-loads-pages"

/**
 * What a page costs to open: how many reads it asks for, how many of them wait for another read
 * to answer first, and how long it stands as a skeleton. Every page is opened four ways in one
 * tab: a document load, a first visit from another page of the app, a second visit, and Back.
 *
 *     bun run build && bun run start --hostname 127.0.0.1 --port 43117 &
 *     bun scripts/page-loads.ts --out after.json                 # every page, once
 *     bun scripts/page-loads.ts --only docker,deploy --runs 9    # medians
 *     bun scripts/page-loads.ts --part 1/4                       # every fourth page, to take turns
 *     bun scripts/page-loads.ts --compare before.json after.json # the two side by side
 *
 * The API is the browser specs' own fixtures, so no server is measured and none is needed.
 * Every answer is held for `--latency` milliseconds (150), and so is every other request the app
 * makes for a page (`--wire`, off unless given), which stands for the tunnel it is used through.
 *
 * The counts do not depend on how busy the machine is, as long as `--latency` is well over what a
 * render takes: on a loaded machine take them with `--latency 600`. The times do, so take them on
 * a quiet one and read the load printed beside them.
 */

type Asked = { at: number; until: number; url: string; method: string }

type Visit = {
  /** Reads the page asked for, by address, the shell's own left out. */
  reads: number
  /** Reads sent only once another of the page's reads had answered. */
  waiting: number
  /** The longest chain of reads that waited for one another. */
  depth: number
  /** Reads of an address that was already on its way, or had answered under two seconds before. */
  twice: number
  /** Requests for the page's own code (its RSC payload, its chunks). */
  code: number
  /** Milliseconds with a skeleton on screen, from the press. */
  skeleton: number
  /** Milliseconds from the press until the page was on screen with no skeleton left on it. */
  ready: number
  /** The addresses, and those of them that waited, for reading a chain. */
  asked: string[]
  waited: string[]
  /** Where the skeletons stood, for finding what drew them. */
  grey: string[]
}

/** When the hand came to rest on the link, and when it pressed it. */
type Moments = { pointed: number; pressed: number }

type Figure = Exclude<keyof Visit, "asked" | "waited" | "grey">

const VISITS = ["load", "first", "second", "back"] as const
type Kind = (typeof VISITS)[number]
type Result = { path: string; visits: Partial<Record<Kind, Visit>>; failed?: string }
type Report = { latency: number; wire: number; runs: number; load: number; pages: Result[] }

declare global {
  interface Window {
    __asked?: Asked[]
    __frames?: { at: number; skeleton: boolean; path: string; page: boolean; grey: string[] }[]
    next?: { router?: { push: (path: string) => void } }
  }
}

/** Reads the shell makes on every page: they are its cost, not the page's. */
const SHELL =
  /^\/(auth\/session|system\/(host|metrics)$|assistant$|network\/changes\/current|files\/places|dashboard\/(update|usage-ping|hub|features)|updates\/self|account\/)/

/** A page of the app that is none of the measured ones, to leave to and come from. */
const ELSEWHERE = "/account/sessions"

const args = process.argv.slice(2)
const option = (name: string) => {
  const at = args.indexOf(`--${name}`)
  return at < 0 ? undefined : args[at + 1]
}
const baseURL = option("base") ?? process.env.JD_BROWSER_BASE_URL ?? "http://127.0.0.1:43117"
const latency = Number(option("latency") ?? 150)
const wire = Number(option("wire") ?? 0)
const runs = Number(option("runs") ?? 1)
const workers = Number(option("workers") ?? 2)
const only = option("only")?.split(",")
const [part, parts] = (option("part") ?? "1/1").split("/").map(Number)

/** The longest a page may take to come to rest, over what its answers are held for. */
const SETTLE_MS = 25_000

/** Records what the page asks for and what is on screen, frame by frame, inside the page. */
function watch() {
  // A page and its code are more than the 250 entries a browser keeps unasked.
  performance.setResourceTimingBufferSize(10_000)
  const asked: Asked[] = []
  window.__asked = asked
  const send = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href)
    if (!url.pathname.startsWith("/api/v1")) return send(input, init)
    const entry: Asked = {
      at: performance.now(),
      until: Infinity,
      url: url.pathname.replace(/^\/api\/v1/, "") + url.search,
      method: init?.method ?? "GET",
    }
    asked.push(entry)
    try {
      return await send(input, init)
    } finally {
      entry.until = performance.now()
    }
  }
  /** The parts of the page around a skeleton, as their `data-slot`s and labels name them. */
  const whereabouts = (bone: Element) => {
    const names: string[] = []
    for (let up = bone.parentElement; up && names.length < 4; up = up.parentElement) {
      const name = up.getAttribute("aria-label") ?? up.getAttribute("data-slot") ?? up.id
      if (name) names.unshift(name)
    }
    return names.join(" > ")
  }
  const frames: NonNullable<Window["__frames"]> = []
  window.__frames = frames
  const frame = () => {
    const bones = document.querySelectorAll("[data-workspace-shell-scroll] [data-slot=skeleton]")
    const shown = [...bones].filter((bone) => {
      if (!bone.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
      const box = bone.getBoundingClientRect()
      return box.width > 0 && box.height > 0 && box.top < innerHeight && box.bottom > 0
    })
    const skeleton = shown.length > 0
    const page = document.querySelector("[data-workspace-shell-scroll] [data-slot=page]") !== null
    const last = frames.at(-1)
    // Only what changed: a minute of frames is thousands of the same one.
    if (
      !last ||
      last.skeleton !== skeleton ||
      last.path !== location.pathname ||
      last.page !== page
    )
      frames.push({
        at: performance.now(),
        skeleton,
        path: location.pathname,
        page,
        grey: [...new Set(shown.map(whereabouts))],
      })
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}

/** Waits until nothing is asked for and no skeleton stands, for three looks in a row. */
async function settle(page: Page, path: string) {
  let quiet = 0
  const until = Date.now() + SETTLE_MS + 6 * latency
  while (quiet < 3 && Date.now() < until) {
    await new Promise((done) => setTimeout(done, 120))
    const busy = await page.evaluate(
      (path) =>
        location.pathname !== path ||
        !window.__frames?.at(-1)?.page ||
        window.__frames.at(-1)!.skeleton ||
        // A poll coming round again is not something the page is waiting for.
        (window.__asked ?? []).some(
          (asked, index, all) =>
            asked.until === Infinity &&
            !all.some((other) => other.url === asked.url && other.until < Infinity),
        ),
      path.split("?")[0],
    )
    quiet = busy ? 0 : quiet + 1
  }
  if (quiet >= 3) return
  const [here, ...out] = await page.evaluate(() => [
    location.pathname,
    ...(window.__asked ?? []).filter((one) => one.until === Infinity).map((one) => one.url),
  ])
  // Half a visit is not a small one: the page is measured again rather than counted short.
  throw new Error(`${path} did not come to rest (on ${here}, waiting for ${out.join(", ") || "-"})`)
}

function read(
  asked: Asked[],
  frames: NonNullable<Window["__frames"]>,
  code: number,
  { pointed, pressed: from }: Moments,
  path: string,
) {
  const all = asked.filter((one) => one.at >= pointed - 1 && !SHELL.test(one.url))
  const seen = new Map<string, Asked>()
  let twice = 0
  const reads: (Asked & { level: number })[] = []
  for (const one of all.sort((a, b) => a.at - b.at)) {
    if (one.method !== "GET") continue
    const before = seen.get(one.url)
    if (before) {
      // A poll coming round again is the page's cadence, not a second request for one answer.
      if (one.at < before.until + 2000) twice++
      seen.set(one.url, one)
      continue
    }
    seen.set(one.url, one)
    // What was asked while the link was still being pointed at is waited for by nothing.
    const level =
      one.at < from
        ? 0
        : 1 + Math.max(0, ...reads.filter((r) => r.until <= one.at).map((earlier) => earlier.level))
    reads.push({ ...one, level })
  }
  // Of this visit alone: the frames of the one before would say the page was there already.
  const mine = frames.filter((frame) => frame.path === path.split("?")[0] && frame.at >= from)
  let skeleton = 0
  let ready = 0
  mine.forEach((frame, index) => {
    const end = mine[index + 1]?.at ?? frame.at
    if (frame.skeleton) skeleton += end - frame.at
    if (!frame.page || frame.skeleton) ready = end - from
    else if (index === 0) ready = frame.at - from
  })
  const waited = reads.filter((one) => one.level > 1)
  return {
    reads: reads.length,
    waiting: waited.length,
    depth: Math.max(0, ...reads.map((one) => one.level)),
    twice,
    code,
    skeleton: Math.round(skeleton),
    ready: Math.round(ready),
    asked: reads.map((one) => one.url),
    waited: waited.map((one) => one.url),
    grey: [...new Set(mine.flatMap((frame) => frame.grey))],
  } satisfies Visit
}

async function measure(browser: Browser, { path, mock }: Measured): Promise<Result> {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
    timezoneId: "UTC",
    locale: "en-US",
  })
  const page = await context.newPage()
  // A page that never comes to rest must not hold up the ones after it.
  const watchdog = setTimeout(() => void context.close(), 150_000 + 60 * latency)
  const visits: Result["visits"] = {}
  // An error page has no skeleton either, and would count as a page that is quick to draw.
  let broken = false
  page.on("console", (said) => {
    if (said.text().startsWith("dashboard render failed")) broken = true
  })
  try {
    await page.addInitScript(watch)
    await mock(page)
    // The app's own files go straight through unless they are to wait: a page has fifty of them.
    await page.route(wire > 0 ? "**/*" : "**/api/v1/**", async (route) => {
      const url = new URL(route.request().url())
      const wait = url.pathname.startsWith("/api/v1") ? latency : wire
      if (wait > 0) await new Promise((done) => setTimeout(done, wait))
      await route.fallback().catch(() => {})
    })
    const collect = async (from: Moments) => {
      await settle(page, path)
      const [asked, frames, code] = await page.evaluate((from) => {
        const sent = performance.getEntriesByType("resource").filter((entry) => {
          const url = new URL(entry.name)
          return (
            entry.startTime >= from && /[?&]_rsc=|^\/_next\/static/.test(url.pathname + url.search)
          )
        })
        return [window.__asked!, window.__frames!, sent.length] as const
      }, from.pointed)
      return read(asked, frames, code, from, path)
    }
    /** Goes there as a press does, and says when. Pointing at the link comes first, for a while. */
    const go = (to: string) =>
      page.evaluate(async (to) => {
        const link = document.createElement("a")
        link.href = to
        document.body.append(link)
        const pointed = performance.now()
        const point = { bubbles: true, cancelable: true, pointerType: "mouse", isPrimary: true }
        link.dispatchEvent(new PointerEvent("pointerover", point))
        await new Promise((done) => setTimeout(done, 200))
        link.dispatchEvent(new PointerEvent("pointerdown", point))
        await new Promise((done) => setTimeout(done, 80))
        const pressed = performance.now()
        window.next!.router!.push(to)
        link.remove()
        return { pointed, pressed }
      }, to)

    await page.goto(ELSEWHERE)
    await settle(page, ELSEWHERE)
    visits.first = await collect(await go(path))
    await go(ELSEWHERE)
    await settle(page, ELSEWHERE)
    visits.second = await collect(await go(path))
    await go(ELSEWHERE)
    await settle(page, ELSEWHERE)
    const back = await page.evaluate(() => {
      const pressed = performance.now()
      history.back()
      return { pointed: pressed, pressed }
    })
    visits.back = await collect(back)
    await page.goto(path)
    visits.load = await collect({ pointed: 0, pressed: 0 })
    return broken ? { path, visits: {}, failed: "drew its error page" } : { path, visits }
  } catch (error) {
    return { path, visits, failed: error instanceof Error ? error.message.split("\n")[0] : "?" }
  } finally {
    clearTimeout(watchdog)
    await context.close()
  }
}

const median = (values: number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor((values.length - 1) / 2)] ?? 0

/** The runs of one page as one: the median of each figure. */
function middle(results: Result[]): Result {
  const good = results.filter((one) => !one.failed)
  if (good.length === 0) return results[0]
  const visits: Result["visits"] = {}
  for (const kind of VISITS) {
    const all = good.flatMap((one) => one.visits[kind] ?? [])
    if (all.length === 0) continue
    const of = (key: Figure) => median(all.map((visit) => visit[key]))
    visits[kind] = {
      reads: of("reads"),
      waiting: of("waiting"),
      depth: of("depth"),
      twice: of("twice"),
      code: of("code"),
      skeleton: of("skeleton"),
      ready: of("ready"),
      asked: all[0].asked,
      waited: all[0].waited,
      grey: all[0].grey,
    }
  }
  return { path: good[0].path, visits }
}

const cells = (visit?: Visit) =>
  visit
    ? `${visit.reads} | ${visit.waiting} (${visit.depth}) | ${visit.twice} | ${visit.code} | ${visit.skeleton} | ${visit.ready}`
    : "– | – | – | – | – | –"

function table(report: Report): string {
  const lines = [
    `Answers held ${report.latency} ms, everything else ${report.wire} ms; median of ${report.runs}; load ${report.load.toFixed(0)}.`,
    "",
  ]
  for (const kind of VISITS) {
    const rows = report.pages
      .filter((one) => one.visits[kind])
      .toSorted((a, b) => b.visits[kind]!.skeleton - a.visits[kind]!.skeleton)
    const sum = (key: Figure) => rows.reduce((total, row) => total + row.visits[kind]![key], 0)
    const bones = rows.filter((row) => row.visits[kind]!.skeleton > 0).length
    lines.push(
      `## ${kind}`,
      "",
      "| Page | Reads | Waiting (depth) | Asked twice | Code | Skeleton ms | Ready ms |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      ...rows.map((row) => `| \`${row.path}\` | ${cells(row.visits[kind])} |`),
      `| **All ${rows.length}, ${bones} with a skeleton** | ${sum("reads")} | ${sum("waiting")} | ${sum("twice")} | ${sum("code")} | ${sum("skeleton")} | ${sum("ready")} |`,
      "",
    )
  }
  const failed = report.pages.filter((one) => one.failed)
  if (failed.length > 0)
    lines.push("## Not measured", "", ...failed.map((one) => `- \`${one.path}\`: ${one.failed}`))
  return lines.join("\n")
}

function compare(before: Report, after: Report): string {
  const lines: string[] = []
  for (const kind of VISITS) {
    lines.push(
      `## ${kind}`,
      "",
      "| Page | Reads | Waiting | Asked twice | Code | Skeleton ms | Ready ms |",
      "| --- | --- | --- | --- | --- | --- | --- |",
    )
    const total = {
      reads: [0, 0],
      waiting: [0, 0],
      twice: [0, 0],
      code: [0, 0],
      skeleton: [0, 0],
      ready: [0, 0],
    }
    for (const was of before.pages) {
      const old = was.visits[kind]
      const now = after.pages.find((one) => one.path === was.path)?.visits[kind]
      if (!old || !now) continue
      const pair = (key: keyof typeof total) => {
        total[key][0] += old[key]
        total[key][1] += now[key]
        return old[key] === now[key] ? `${now[key]}` : `${old[key]} → ${now[key]}`
      }
      lines.push(
        `| \`${was.path}\` | ${pair("reads")} | ${pair("waiting")} | ${pair("twice")} | ${pair("code")} | ${pair("skeleton")} | ${pair("ready")} |`,
      )
    }
    const sum = (key: keyof typeof total) => `**${total[key][0]} → ${total[key][1]}**`
    lines.push(
      `| **All** | ${sum("reads")} | ${sum("waiting")} | ${sum("twice")} | ${sum("code")} | ${sum("skeleton")} | ${sum("ready")} |`,
      "",
    )
  }
  return lines.join("\n")
}

const reportOf = async (file: string) => JSON.parse(await readFile(resolve(file), "utf8")) as Report

if (args.includes("--compare")) {
  const [before, after] = args.slice(args.indexOf("--compare") + 1)
  console.log(compare(await reportOf(before), await reportOf(after)))
} else {
  const wanted = PAGES.filter(
    ({ path }) => !only || only.some((one) => (one === "/" ? path === "/" : path.includes(one))),
  ).filter((_, i) => i % parts === part - 1)
  const browser = await chromium.launch()
  const taken = new Map<string, Result[]>()
  const queue = Array.from({ length: runs }, () => wanted).flat()
  const loads: number[] = []
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      loads.push(loadavg()[0])
      let result = await measure(browser, next)
      // A page that failed on a busy machine is given one more try.
      if (result.failed) result = await measure(browser, next)
      taken.set(next.path, [...(taken.get(next.path) ?? []), result])
      console.error(result.failed ? `✗ ${next.path}: ${result.failed}` : `✓ ${next.path}`)
    }
  }
  await Promise.all(Array.from({ length: workers }, work))
  await Promise.race([browser.close(), new Promise((done) => setTimeout(done, 5000))])
  const report: Report = {
    latency,
    wire,
    runs,
    load: median(loads),
    pages: wanted.map(({ path }) => middle(taken.get(path)!)),
  }
  const out = option("out")
  if (out) await writeFile(resolve(out), JSON.stringify(report, null, 1))
  console.log(table(report))
}
// A browser that would not close must not keep the script waiting.
process.exit()
