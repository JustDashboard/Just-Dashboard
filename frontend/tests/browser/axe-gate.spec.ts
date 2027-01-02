import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"
import { ROUTES } from "./every-route"
import { KNOWN, UNREAD } from "./axe-known"
import { fadedText } from "./faded"
import { arrived, unread, waiting } from "./unread"

/**
 * The accessibility gate: axe on every page the fixtures reach, failing on a
 * serious or a critical violation.
 *
 * Until 0.9.0 axe ran only in the UI-system analysis, and 169 of its 170
 * pages failed at least one rule. Two critical ones (a row group missing its
 * parent role on Git, an unnamed button on a board) and every skipped heading
 * level reached a release with nothing to say so. The rules here are axe's
 * own set as it ships, at the impact axe gives them: WCAG 2.0 to 2.2 A and
 * AA and axe's best practices, without the two it leaves off by default
 * (AAA contrast, and the 24px target size, which a person meets as the 44px
 * press box the touch-target checks hold). Moderate and minor findings are
 * left to review: axe reports some of them on markup that is right, and a
 * gate that cries wolf is one people learn to rerun.
 *
 * A route is opened with the fixture its own spec uses, so the page axe reads
 * is the one that spec asserts, with rows, figures and controls in it. A page
 * whose fixture is private to its spec is opened with the nearest shared one;
 * an empty list drawn then is still a state a person meets, and is held to the
 * same rules. An error screen, a part that could not be read, a placeholder
 * that stays or a page without a word is not: it is the fixture leaving an
 * answer out, axe finds nothing on it, and the page itself is never looked at.
 * Such a route fails the gate unless `UNREAD` names what it draws and why.
 *
 * Every page is read at a desk's width. The shell, a page of each register,
 * a detail page with its rail and a settings page are read on a touch phone
 * as well, where the shell trades its rail for a bottom bar and an identity
 * line trades its words for icons.
 */

/**
 * Read on a touch phone too: the Overview, the shell, a reading page, a flow
 * page, a detail page with its views, a settings page, the identity lines
 * whose verbs become icons there, and the pages the gate had only ever read
 * as an error screen, or without some of their answers, until 1 Jan 2027,
 * which no width had been checked at.
 */
const ON_A_PHONE = new Set([
  "overview",
  "audit",
  "account",
  "account__security",
  "docker__containers",
  "deploy__id",
  "deploy__new",
  "backups__new",
  "backups__import",
  "dashboard",
  "dashboard__configuration",
  "dashboard__link",
  "dashboard__migration",
  "deploy__id__assistant",
  "proxy__new",
  "deploy__id__deployments__compare",
  "deploy__id__settings__general",
  "docker__containers__id",
  "processes__pm2__app",
  "proxy",
  "proxy__alerts",
  "proxy__certificates__name",
  "proxy__ports__port",
  "proxy__sites",
  "proxy__streams",
  "proxy__streams__name",
  "proxy__traffic",
  "proxy__traffic--errors",
  "databases__id__settings__resources",
  "databases__id",
  "databases__4",
  "databases__id__access",
  "databases__id__access__account",
  "databases__id__backups",
  "databases__id__generate",
  "databases__id__import",
  "databases__id__import--copying",
  "databases__id__performance",
  "databases__id__performance--statements",
  "databases__id__performance__sessions__pid",
  "databases__id__performance__statements__key",
  "databases__id__performance__tables__name",
  "databases__id__settings__extensions",
  "databases__id__settings__network",
  "databases__id__settings__parameters",
  "databases__id__settings__pooling",
  "databases__id__settings__version",
  "excalidraw__id",
  "files",
  "files__editor",
  "processes",
  "processes__scheduled",
  "network__captures",
  "network__captures__id",
  "network__drift",
  "network__egress",
  "network__egress__name",
  "network__flows",
  "network__investigate",
  "network__runs",
  "network__runs__id",
  "remote-desktop__id",
  "vms",
  "vms__provider--setup",
  "vms__provider__id",
  "vms__new",
])

// A name that is no route would read nothing, and say nothing about it.
for (const name of [...ON_A_PHONE, ...Object.keys(UNREAD)]) {
  if (!ROUTES.some(([route]) => route === name)) throw new Error(`the gate has no route ${name}`)
}

/**
 * Waits for the page at rest: drawn, its reads landed (no bone and nothing
 * busy left, further down the page either), and nothing still on its way in.
 * What stays is the gate's to refuse. A page that polls is never idle on the
 * network, so that wait is short and its end is not an error.
 */
async function settle(page: Page) {
  await expect(page.locator("main, [data-slot=page]").first()).toBeVisible({ timeout: 20_000 })
  await arrived(page, 8_000)
  await page.waitForLoadState("networkidle", { timeout: 2_500 }).catch(() => undefined)
  // What the last answer opened may have asked for more.
  await arrived(page, 8_000)
  // A figure that has just landed is still rising, and a colour mid-fade is a
  // contrast axe would measure on the way in rather than at rest.
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        const until = Date.now() + 2_000
        const check = () => {
          const moving = document
            .getAnimations()
            .some(
              (pass) =>
                pass.playState === "running" && pass.effect?.getTiming().iterations !== Infinity,
            )
          if (!moving || Date.now() > until) done()
          else requestAnimationFrame(check)
        }
        check()
      }),
  )
}

/**
 * The finding in the UI-system analysis that holds each rule `KNOWN` lists.
 *
 * A11Y-05, label in name (WCAG 2.5.3): a control whose `aria-label` does not
 * begin with the words it shows, so a person who speaks the words they see
 * is not understood. The shell's were fixed in 0.9.0 (the account card, the
 * search); the pages' own, most of them from three shared rows — a rail's row
 * (`components/rail.tsx`), a `ChoiceRow`'s link (named by its `verb`, "Open
 * ens3", over a title with more words in it) and the process and service
 * tables' row links — were fixed by 14 Dec 2026 (#738, #728): each press is
 * laid over its words, or named by them first. `KNOWN` lists none today.
 */
const FINDING: Record<string, string> = {
  "label-content-name-mismatch": "A11Y-05",
}

type Violation = {
  rule: string
  impact: string | null | undefined
  help: string
  nodes: { element: string; target: string; html: string; why: string | undefined }[]
}

/**
 * An element's name with what the fixtures' clocks move taken out: a date, a
 * time of day and an age. A fixture reads the clock when it loads, so a
 * backup run named "Run 100, success, Nov 25, 2026 11:55" today is another
 * name tomorrow.
 */
function steady(name: string): string {
  return name
    .replace(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}(?:, \d{4})?/g, "<date>")
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, "<time>")
    .replace(
      /\b\d+(?:\.\d+)? ?(?:s|m|h|d|w|sec|secs|seconds?|min|mins|minutes?|hours?|days?|weeks?|months?|years?) ago\b/g,
      "<age>",
    )
}

/**
 * Every serious or critical violation axe finds, with every node it names.
 * Each node is named as the element it is, its tag and its `aria-label`
 * (`button "Show the 16 events"`), which is what `KNOWN` holds it by:
 * axe's own target is a CSS path, and for one node in five it is made of
 * Tailwind classes, child positions or React's generated ids, which a restyle
 * or another render order changes. A node with no label of its own keeps
 * axe's target.
 */
async function serious(page: Page): Promise<Violation[]> {
  const result = await new AxeBuilder({ page }).analyze()
  const violations = result.violations.filter(
    (violation) => violation.impact === "serious" || violation.impact === "critical",
  )
  const targets = violations.flatMap((violation) =>
    violation.nodes.map((node) => node.target.join(" ")),
  )
  const elements = await page.evaluate(
    (targets) =>
      targets.map((target) => {
        let found: Element | null = null
        try {
          found = document.querySelector(target)
        } catch {
          // A target in a frame or a shadow root is not a selector of this document.
        }
        const label = found?.getAttribute("aria-label")?.replace(/\s+/g, " ").trim()
        return found && label ? `${found.tagName.toLowerCase()} "${label}"` : target
      }),
    targets,
  )
  const named = elements.map(steady)
  let at = 0
  return violations.map((violation) => ({
    rule: violation.id,
    impact: violation.impact,
    help: violation.help,
    nodes: violation.nodes.map((node) => ({
      element: named[at++],
      target: node.target.join(" "),
      html: node.html.slice(0, 160),
      why: node.failureSummary?.split("\n").slice(1, 3).join(" ").trim(),
    })),
  }))
}

/**
 * The presses laid over their words (`ChoiceRow`, `RankList`, a `StatButton`
 * tile, a `ReadingLine`, a backup's run) whose
 * name leaves out the first words they lie over: the thing's own name, as
 * "ens3" is in "ens3 bridge". Axe cannot see these: an empty link has no
 * content to compare its name with, so a row named "Open Traffic" over
 * "Requests" passed it while a person who says "Requests" was not understood
 * (WCAG 2.5.3). A press is one of these when it is empty, named, and drawn
 * out of the flow over its holder at more than a pixel, and only the words
 * it is drawn over are read, so a form's `sr-only` submit and a rail's edge
 * toggle are not. The rest of the words under a press (a `Tag`, a port) may
 * stay out of its name; the first run may not. Words the page does not draw
 * (a phone's half of a responsive pair) are not read.
 */
async function unspoken(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
    const says = (name: string[], run: string[]) =>
      run.length === 0 ||
      name.some((_, at) => run.every((word, offset) => name[at + offset] === word))
    const presses = [...document.querySelectorAll("a[aria-label], button[aria-label]")].filter(
      (press) =>
        press.childNodes.length === 0 &&
        getComputedStyle(press).position === "absolute" &&
        press.checkVisibility() &&
        press.getBoundingClientRect().width > 1,
    )
    const found: string[] = []
    for (const press of presses) {
      const holder = press.parentElement
      if (!holder) continue
      let first = ""
      const box = press.getBoundingClientRect()
      // Only words the press is drawn over: a rail's edge toggle sits beside
      // the sidebar's words, not on them.
      const under = (node: Node) => {
        const range = document.createRange()
        range.selectNodeContents(node)
        const at = range.getBoundingClientRect()
        // Where the words start: a truncated title runs on past the press.
        const x = at.left + Math.min(1, at.width / 2)
        const y = at.top + at.height / 2
        return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
      }
      const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (press.contains(node) || !node.parentElement?.checkVisibility() || !under(node)) continue
        const text = node.textContent?.trim() ?? ""
        if (words(text).length === 0) continue
        first = text
        break
      }
      const name = press.getAttribute("aria-label") ?? ""
      if (!says(words(name), words(first))) found.push(`"${name}" over "${first}"`)
    }
    return found
  })
}

/**
 * Holds a route to drawing its page, and not an error or a placeholder where
 * its content should be. What `UNREAD` lists is waited for, since a read fails
 * only once it has been asked again; a part of it that never comes is one the
 * fixture answers by now.
 */
async function drawsItself(page: Page, key: string, url: string) {
  const known = [...(UNREAD[key.replace(/ at 390$/, "")]?.drawn ?? [])].sort()
  const stands = async () => [...(await unread(page)), ...(await waiting(page))].sort()
  if (known.length > 0) {
    await expect
      .poll(stands, { timeout: 12_000 })
      .toEqual(known)
      .catch(() => undefined)
  }
  expect(
    await stands(),
    `what ${url} draws in place of its content: give the page the answer it asks for, ` +
      "or take what it no longer draws out of UNREAD in axe-known.ts",
  ).toEqual(known)
}

/** How many of each element fail each rule. */
function tally(found: Violation[]) {
  const counts = new Map<string, Map<string, number>>()
  for (const violation of found) {
    const rule = counts.get(violation.rule) ?? new Map<string, number>()
    for (const node of violation.nodes) rule.set(node.element, (rule.get(node.element) ?? 0) + 1)
    counts.set(violation.rule, rule)
  }
  return counts
}

/**
 * Reads the page with axe and holds it to the gate, less the elements `KNOWN`
 * names for it. Every node axe reports is compared, element by element: a
 * second control failing a rule the route already has in the list fails the
 * gate, and so does one fixed among several until its count comes down, so
 * the list only ever shrinks.
 *
 * A known violation is often in something a later read draws with no bone
 * standing for it (the ad-blocker's row on DNS services), so on a busy
 * machine it can land after `settle` has stopped waiting. The page then read
 * as fixed, and the gate told whoever was running it to take a line out of
 * `KNOWN` that is still needed. So a route is called fixed only after it has
 * been read again, for long enough for that read to land.
 *
 * What stands in place of the page is held to `UNREAD` first, in the same two
 * ways: a finding on an error screen is no finding of this route's.
 */
async function gate(page: Page, key: string, url: string) {
  await drawsItself(page, key, url)
  let found = await serious(page)
  const known = KNOWN[key] ?? {}
  const gone = () => {
    const counts = tally(found)
    return Object.entries(known).flatMap(([rule, elements]) =>
      Object.entries(elements)
        .map(([element, count]) => ({
          rule,
          element,
          fixed: count - (counts.get(rule)?.get(element) ?? 0),
        }))
        .filter((entry) => entry.fixed > 0),
    )
  }
  if (gone().length > 0) {
    await expect
      .poll(
        async () => {
          found = await serious(page)
          return gone().length
        },
        { timeout: 12_000, intervals: [1_000, 2_000, 3_000] },
      )
      .toBe(0)
      .catch(() => undefined)
  }
  const counts = tally(found)
  // The elements past what the list allows, each with its nodes; at most five
  // of them are printed, which is all a report needs to say where.
  const fresh = found.flatMap((violation) => {
    const elements = [...new Set(violation.nodes.map((node) => node.element))]
    return elements
      .map((element) => ({
        rule: violation.rule,
        impact: violation.impact,
        help: violation.help,
        element,
        found: counts.get(violation.rule)?.get(element) ?? 0,
        known: known[violation.rule]?.[element] ?? 0,
        nodes: violation.nodes.filter((node) => node.element === element).slice(0, 5),
      }))
      .filter((entry) => entry.found > entry.known)
  })
  expect(fresh, `serious or critical axe violations on ${url}`).toEqual([])
  expect(await unspoken(page), `presses on ${url} not named by the words they lie over`).toEqual([])
  // Axe measures a faded word's contrast, and passes one that only just keeps it on this ground.
  expect(await fadedText(page), `words faded with opacity on ${url}`).toEqual([])
  const fixed = gone()
  expect(
    fixed.map(
      ({ rule, element, fixed }) =>
        `${rule} (${FINDING[rule] ?? "no finding"}): ${element}${fixed > 1 ? ` ×${fixed}` : ""}`,
    ),
    `fixed on ${key}: take these out of KNOWN in axe-known.ts, or lower their count`,
  ).toEqual([])
}

// CI's planner (scripts/ci-plan.py) counts these routes itself; an axe page costs about 1.2
// ordinary tests (measured 17 Nov 2026), which is the weight it needs from here.
// ci-plan: each weighs 1.2
for (const [name, url, mock] of ROUTES) {
  test(`axe finds nothing serious on ${name}`, async ({ page }) => {
    test.setTimeout(60_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await mock(page)
    await page.goto(url)
    await settle(page)
    await gate(page, name, url)
  })
}

test.describe("on a touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  for (const [name, url, mock] of ROUTES.filter(([name]) => ON_A_PHONE.has(name))) {
    test(`axe finds nothing serious on ${name}`, async ({ page }) => {
      test.setTimeout(60_000)
      await mock(page)
      await page.goto(url)
      await settle(page)
      await gate(page, `${name} at 390`, `${url} at 390`)
    })
  }
})
