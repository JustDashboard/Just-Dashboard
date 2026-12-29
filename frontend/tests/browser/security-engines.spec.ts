import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Locator, type Page } from "@playwright/test"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import {
  crowdsecCapped,
  crowdsecEngine,
  crowdsecMissing,
  crowdsecTrouble,
  fresh,
  iso,
  mockIntrusion,
  suricata,
  suricataEngine,
  suricataIps,
  suricataMissing,
  suricataRule,
  suricataSettingUp,
  suricataStale,
  viewer,
  type Mutation,
} from "./security-intrusion-fixture"
import { loaded } from "./network-fixture"
import { risen } from "./risen"
import { rowHeights } from "./row-heights"

/**
 * The CrowdSec and Suricata views of Intrusion against a mocked API: each is
 * a reading view on one column — the engine's line, what is wrong with the
 * button that fixes it, then its tables — and holds its shape while its read
 * is out. The page's shell (its line, its tabs, the Blocked view) is
 * `security-intrusion.spec.ts`'s.
 */

const CROWDSEC = "/security/intrusion?tab=crowdsec"
const SURICATA = "/security/intrusion?tab=suricata"

const view = (page: Page) => page.getByRole("tabpanel")
const head = (page: Page) => view(page).locator("[data-slot=engine-head]")
const finding = (page: Page, id: string) => view(page).locator(`[data-finding="${id}"]`)

/** The routes that start a job answer with one, as the server does. */
const JOB_PATHS = [
  "/packages/install",
  "/security/crowdsec/hub/upgrade",
  "/security/crowdsec/logs/",
  "/security/suricata/interface",
  "/security/suricata/rules/update",
  "/security/suricata/start",
]

async function answerJobs(page: Page) {
  await page.route("**/api/v1/**", (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, "")
    if (request.method() !== "POST" || !JOB_PATHS.some((p) => path.startsWith(p))) {
      return route.fallback()
    }
    return route.fulfill({
      json: {
        id: "job-1",
        kind: "engine",
        title: path,
        status: "succeeded",
        exitCode: 0,
        startedAt: iso(0),
        endedAt: iso(0),
        lines: 0,
      },
    })
  })
}

/** Counts the reads of one route, to see that a verb reads the view again. */
function countReads(page: Page, path: string) {
  const reads = { count: 0 }
  page.on("request", (request) => {
    if (request.method() === "GET" && new URL(request.url()).pathname === `/api/v1${path}`) {
      reads.count++
    }
  })
  return reads
}

async function mock(
  page: Page,
  overrides: Record<string, unknown>,
  mutations: Mutation[] = [],
  options: Omit<NonNullable<Parameters<typeof mockIntrusion>[2]>, "overrides"> = {},
) {
  await mockIntrusion(page, mutations, { overrides, ...options })
  await answerJobs(page)
  // The job routes answer above; record them here as the fixture would.
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, "")
    if (request.method() === "POST" && JOB_PATHS.some((p) => path.startsWith(p))) {
      mutations.push({ method: "POST", path, body: request.postDataJSON() })
    }
  })
}

const heights = async (rows: Locator) =>
  new Set(
    (await Promise.all((await rows.all()).map((row) => row.boundingBox()))).map((box) =>
      Math.round(box!.height),
    ),
  )

/* CrowdSec */

test("CrowdSec opens on its line and its tables, with nothing to fix", async ({ page }) => {
  test.slow()
  await mock(page, { "/security/crowdsec/": crowdsecEngine })
  await page.goto(CROWDSEC)
  await loaded(page)

  await expect(head(page)).toContainText("CrowdSec")
  await expect(head(page).getByText("enforcing", { exact: true })).toBeVisible()
  await expect(head(page).locator("[data-fact=version]")).toHaveText("v1.6.4")
  await expect(head(page).locator("[data-fact=lapi]")).toHaveText("127.0.0.1:8080/")
  await expect(head(page).locator("[data-fact=console]")).toHaveText("shares with the community")
  await expect(head(page)).toContainText("since 3d")
  // An engine that is well says nothing about it.
  await expect(view(page).locator("[data-slot=crowdsec-findings]")).toHaveCount(0)
  // No reading tiles, no picture, no band.
  await expect(view(page).locator("[data-slot=reading-line]")).toHaveCount(0)
  await expect(view(page).locator("[data-slot=wire-flow]")).toHaveCount(0)
  await expect(view(page).locator("[data-slot=bar-reading]")).toHaveCount(0)

  const decisions = view(page).locator("[data-slot=crowdsec-decisions]")
  const rows = decisions.getByRole("table", { name: "Decisions in force" }).locator("tbody tr")
  await expect(rows).toHaveCount(12)
  // The community and the lists are one line, not thousands of rows.
  await expect(decisions.locator("[data-slot=blocklist-line]")).toHaveText(
    "Also in force and not listed: 15,002 from the community blocklist and 900 from firehol_l1.",
  )
  // The origin in words.
  await expect(rows.filter({ hasText: "203.0.113.9" })).toContainText("this server")
  await expect(rows.filter({ hasText: "192.0.2.77" })).toContainText("by hand")
  await expect(rows.filter({ hasText: "203.0.113.9" })).toContainText("crowdsecurity/ssh-bf")

  // Who decided, as filters with their counts.
  const who = decisions.getByRole("group", { name: "Who decided" })
  await who.getByRole("button", { name: /^By hand/ }).click()
  await expect(rows).toHaveCount(1)
  await who.getByRole("button", { name: /^This server/ }).click()
  await expect(rows).toHaveCount(11)
  await who.getByRole("button", { name: /^All/ }).click()
  await decisions.getByLabel("Search the decisions").fill("2001:db8")
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("2001:db8:51::7")
  await decisions.getByLabel("Search the decisions").fill("nothing-like-it")
  await expect(decisions).toContainText("No decision matches.")

  // The alerts are the detections: the ban by hand is a decision, not an alert.
  const alerts = view(page).getByRole("table", { name: "Alerts this server raised" })
  await expect(alerts.locator("tbody tr")).toHaveCount(6)
  await expect(alerts).not.toContainText("manual 'ban'")

  const bouncers = view(page).getByRole("table", { name: "Bouncers" })
  await expect(bouncers.locator("tbody tr")).toHaveCount(3)
  await expect(bouncers.locator("tbody tr").filter({ hasText: "old-nginx-bouncer" })).toContainText(
    "key revoked",
  )
  await expect(
    bouncers.locator("tbody tr").filter({ hasText: "firewall-bouncer-nftables" }),
  ).toContainText("every port")

  const reads = view(page).getByRole("table", { name: "What CrowdSec reads" })
  await expect(reads.locator("tbody tr")).toHaveCount(3)
  await expect(reads.locator("tbody tr").first()).toContainText("/var/log/auth.log")
  await expect(reads.locator("tbody tr").first()).toContainText("18,234")
  await expect(reads.locator("tbody tr").last()).toContainText("nothing yet")
  // Hub items show only when one needs looking at.
  await expect(view(page).locator("[data-slot=crowdsec-hub]")).toHaveCount(0)
})

test("releasing a decision asks, sends that decision's delete and reads CrowdSec again", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mock(page, { "/security/crowdsec/": crowdsecEngine }, mutations)
  const reads = countReads(page, "/security/crowdsec/")
  await page.goto(CROWDSEC)
  await loaded(page)
  const before = reads.count

  await view(page).getByRole("button", { name: "Release 198.51.100.4", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Release 198.51.100.4" })
  await expect(dialog).toContainText("next pull")
  expect(mutations.filter((m) => m.method === "DELETE")).toHaveLength(0)
  await dialog.getByRole("button", { name: "Release", exact: true }).click()
  await expect
    .poll(() => mutations.filter((m) => m.method === "DELETE").map((m) => m.path))
    .toEqual(["/security/crowdsec/decisions/12"])
  await expect.poll(() => reads.count).toBeGreaterThan(before)
})

test("a release says itself once, and a decision already gone is said, not failed", async ({
  page,
}) => {
  await mock(page, { "/security/crowdsec/": crowdsecEngine })
  let gone = false
  await page.route("**/api/v1/security/crowdsec/decisions/*", (route) =>
    route.request().method() === "DELETE" && gone
      ? route.fulfill({
          status: 409,
          json: {
            error: { code: "decision_gone", message: "that decision is no longer in force" },
          },
        })
      : route.fallback(),
  )
  await page.goto(CROWDSEC)
  await loaded(page)
  const toasts = page.locator("[data-sonner-toast]")
  const release = async () => {
    await view(page).getByRole("button", { name: "Release 198.51.100.4", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "Release 198.51.100.4" })
    await dialog.getByRole("button", { name: "Release", exact: true }).click()
    await expect(dialog).toHaveCount(0)
  }
  await release()
  await expect(toasts.filter({ hasText: "198.51.100.4 released" })).toHaveCount(1)
  // The dialog's own "completed" was a second toast for the same release.
  await expect(toasts.filter({ hasText: "completed" })).toHaveCount(0)

  gone = true
  await release()
  await expect(toasts.filter({ hasText: "198.51.100.4 was no longer banned" })).toHaveCount(1)
  await expect(toasts.filter({ hasText: "failed" })).toHaveCount(0)
})

test("a fix's console stays when the read it refreshes clears its finding", async ({ page }) => {
  let fixed = false
  await mock(page, { "/security/crowdsec/": crowdsecTrouble })
  await page.route("**/api/v1/security/crowdsec/", (route) =>
    fixed && route.request().method() === "GET"
      ? route.fulfill({ json: fresh(crowdsecEngine) })
      : route.fallback(),
  )
  await page.goto(CROWDSEC)
  await loaded(page)
  await finding(page, "log-nginx").getByRole("button", { name: "Read", exact: true }).click()
  await expect(view(page).getByText("/security/crowdsec/logs/nginx").first()).toBeVisible()
  fixed = true
  await page.getByRole("button", { name: "More actions for intrusion prevention" }).click()
  await page.getByRole("menuitem", { name: "Read again" }).click()
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(view(page).locator("[data-slot=crowdsec-findings] [data-finding]")).toHaveCount(0)
  await expect(view(page).getByText("/security/crowdsec/logs/nginx").first()).toBeVisible()
})

test("a capped read says it stops, and shows fifty rows until asked for all", async ({ page }) => {
  await mock(page, { "/security/crowdsec/": crowdsecCapped })
  await page.goto(CROWDSEC)
  const decisions = view(page).locator("[data-slot=crowdsec-decisions]")
  const rows = decisions.locator("tbody tr")
  await expect(rows).toHaveCount(50)
  await expect(decisions.locator("[data-slot=decisions-cap]")).toHaveText(
    "The read stops at the newest 60; more of this server's are in force.",
  )
  await expect(decisions).toContainText("newest 60")
  await decisions.getByRole("button", { name: "Show all 60" }).click()
  await expect(rows).toHaveCount(60)
})

test("each CrowdSec finding is one sentence with the button that fixes it", async ({ page }) => {
  test.slow()
  const mutations: Mutation[] = []
  await mock(page, { "/security/crowdsec/": crowdsecTrouble }, mutations)
  await page.goto(CROWDSEC)
  await loaded(page)

  const list = view(page).locator("[data-slot=crowdsec-findings] [data-finding]")
  // Worst first: the reader's own address, then what stops enforcement.
  await expect(list).toHaveCount(7)
  expect(await list.evaluateAll((rows) => rows.map((r) => r.getAttribute("data-finding")))).toEqual(
    ["yours", "lapi", "enforcement", "firewall-mode", "log-nginx", "log-caddy", "hub"],
  )
  await expect(finding(page, "yours")).toContainText("A decision bans the address you are using")
  await expect(
    view(page)
      .locator("[data-decision='11'] [data-slot=tag]")
      .getByText("your address", { exact: true }),
  ).toBeVisible()
  await expect(finding(page, "lapi")).toContainText("CrowdSec's local API does not answer")
  await expect(finding(page, "enforcement")).toContainText("No bouncer is pulling decisions")
  await expect(finding(page, "firewall-mode")).toContainText(
    "The firewall bouncer drives nftables and nft is not installed",
  )
  await expect(finding(page, "log-nginx")).toContainText("CrowdSec does not read the nginx log")
  await expect(finding(page, "log-caddy")).toContainText("The caddy log is read without its parser")
  await expect(finding(page, "hub")).toContainText("2 hub items are out of date")

  // Each verb is one word and sends its own request.
  await finding(page, "lapi").getByRole("button", { name: "Restart", exact: true }).click()
  await expect
    .poll(() => mutations.map((m) => m.path))
    .toContain("/systemd/crowdsec.service/restart")
  await finding(page, "enforcement").getByRole("button", { name: "Restart", exact: true }).click()
  await expect
    .poll(() => mutations.map((m) => m.path))
    .toContain("/systemd/crowdsec-firewall-bouncer.service/restart")
  await finding(page, "firewall-mode").getByRole("button", { name: "Install", exact: true }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/packages/install")?.body)
    .toEqual({ packages: ["nftables"] })
  await finding(page, "log-nginx").getByRole("button", { name: "Read", exact: true }).click()
  await expect.poll(() => mutations.map((m) => m.path)).toContain("/security/crowdsec/logs/nginx")
  await finding(page, "log-caddy").getByRole("button", { name: "Install", exact: true }).click()
  await expect.poll(() => mutations.map((m) => m.path)).toContain("/security/crowdsec/logs/caddy")
  await finding(page, "hub").getByRole("button", { name: "Upgrade", exact: true }).click()
  await expect.poll(() => mutations.map((m) => m.path)).toContain("/security/crowdsec/hub/upgrade")

  const hub = view(page).getByRole("table", { name: "Hub items to look at" })
  await expect(hub.locator("tbody tr")).toHaveCount(3)
  await expect(hub.locator("tbody tr").last()).toContainText("edited by hand")

  // Releasing one's own address asks first, as every release does.
  await finding(page, "yours").getByRole("button", { name: "Release", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "Release 203.0.113.9" })).toBeVisible()
})

test("on a phone a decision about your address says so whole, on every row's second line", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await mock(page, { "/security/crowdsec/": crowdsecTrouble })
  await page.goto(CROWDSEC)
  await loaded(page)
  const yours = view(page).locator("[data-decision='11']")
  // The address takes its own line. Its mark stays whole beneath it.
  await expect(yours.locator("[data-slot=tag]")).toBeHidden()
  const mark = yours.locator(".text-destructive:not([data-slot=tag])", { hasText: "your address" })
  await expect(mark).toBeVisible()
  const whole = await mark.evaluate((el) => {
    const line = el.parentElement!.getBoundingClientRect()
    return el.getBoundingClientRect().right <= line.right + 0.5
  })
  expect(whole).toBe(true)
  // The reader's own address gets a separate warning before its origin.
  // Unmarked IPv4 rows still share one height.
  const rows = view(page).locator("[data-decision]")
  const oneLine = view(page)
    .locator("[data-decision]:not([data-decision='11'])")
    .filter({ has: page.locator("td:first-child > span:first-child", { hasNotText: /[:/]/ }) })
  expect(new Set(await rowHeights(oneLine)).size).toBe(1)
  const lines = await yours
    .locator("[data-slot=decision-marks]")
    .evaluate(
      (line) => line.getBoundingClientRect().height / parseFloat(getComputedStyle(line).lineHeight),
    )
  expect(Math.round(lines)).toBe(2)
  // Every mark on every row's second line is whole, the words after "your
  // address" included: none runs past its line or under an ellipsis.
  const cutMarks = () =>
    view(page)
      .locator("[data-slot=decision-marks]")
      .evaluateAll((lines) =>
        lines.flatMap((line) => {
          const box = line.getBoundingClientRect()
          return [...line.querySelectorAll("span")]
            .filter((mark) => {
              const own = mark.getBoundingClientRect()
              return own.right > box.right + 0.5 || mark.scrollWidth > mark.clientWidth + 0.5
            })
            .map((mark) => mark.textContent)
        }),
      )
  expect(await cutMarks()).toEqual([])

  // A list's name too long for the line beside "your address" goes to a line
  // of its own, whole; only that row is taller.
  const list = "lists:firehol_webclient_abuse_tracker"
  await mock(page, {
    "/security/crowdsec/": {
      ...crowdsecTrouble,
      decisions: crowdsecTrouble.decisions.map((d) =>
        d.id === 11 ? { ...d, origin: list, scope: "Range" } : d,
      ),
    },
  })
  await page.goto(CROWDSEC)
  await loaded(page)
  await risen(page)
  await page.evaluate(() => document.fonts.ready)
  await expect(yours).toContainText("list firehol_webclient_abuse_tracker")
  expect(await cutMarks()).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
  expect(new Set(await rowHeights(oneLine)).size).toBe(1)
  expect(await rows.count()).toBeGreaterThan(await oneLine.count())
})

test("on a phone the decisions' count shares the search's line, and a bare row keeps its height", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  // One decision with neither a scope word nor an origin: its second line is
  // still a line, so the row is the height of every other.
  const [first, ...rest] = crowdsecEngine.decisions
  await mock(page, {
    "/security/crowdsec/": {
      ...crowdsecEngine,
      decisions: [{ ...first, scope: "Ip", origin: "" }, ...rest],
    },
  })
  await page.goto(CROWDSEC)
  await loaded(page)
  await risen(page)
  const decisions = view(page).locator("[data-slot=crowdsec-decisions]")
  const count = decisions.locator("[data-slot=panel-count]")
  const search = decisions.getByLabel("Search the decisions")
  await expect(count).toBeVisible()
  const [a, b] = [(await count.boundingBox())!, (await search.boundingBox())!]
  // On one line: the count's middle lies within the field's height.
  expect(a.y + a.height / 2).toBeGreaterThan(b.y)
  expect(a.y + a.height / 2).toBeLessThan(b.y + b.height)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
  const rows = decisions.locator("[data-decision]")
  expect(new Set(await rowHeights(rows)).size).toBe(1)
})

test("a decision's address is read whole: IPv4 on one line at a phone's width, IPv6 broken at its colons", async ({
  page,
}) => {
  // The longest IPv4 address and range there are, an IPv6 address far wider
  // than a phone's column, and the widest end there is beside them: a ban
  // by hand for a year, "in 364d". The Until column is as wide as its widest
  // cell, and what it takes the address loses.
  const [first, second, third, fourth, ...rest] = crowdsecEngine.decisions
  const wide = "2001:db8:ffff:ffff:ffff:ffff:ffff:fff1"
  await mock(page, {
    "/security/crowdsec/": {
      ...crowdsecEngine,
      decisions: [
        { ...first, value: "255.255.255.255" },
        { ...second, value: "198.51.100.255/32", scope: "Range" },
        { ...third, value: wide },
        { ...fourth, duration: "8759h0m0s", until: iso(-(364 * 24 + 23) * 60) },
        ...rest,
      ],
    },
  })
  for (const [width, height] of [
    [390, 844],
    [768, 1024],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height })
    await page.goto(CROWDSEC)
    await loaded(page)
    const decisions = view(page).locator("[data-slot=crowdsec-decisions]")
    const cells = decisions.locator("[data-decision] td:first-child")
    // `loaded` does not wait out the engine's reading rows: the table first,
    // or the check below passes over no cells at all.
    const ipv6 = decisions.locator(`[data-decision] td:first-child`, { hasText: wide })
    await expect(ipv6).toContainText(wide)
    await risen(page)
    await page.evaluate(() => document.fonts.ready)
    // Nothing cut: no cell holds more than it shows.
    const cut = await cells.evaluateAll((tds) =>
      tds.filter((td) => td.scrollWidth > td.clientWidth).map((td) => td.textContent),
    )
    expect(cut, `cut at ${width}`).toEqual([])
    // An IPv4 address is one line at every width. The cell's scrollWidth
    // above does not count what an ellipsis hides; the address cut to one
    // is drawn in pieces, more than one rect.
    // (The value's own span: the hidden scenario column holds slashes.)
    const lines = await decisions
      .locator("[data-decision] td:first-child > span:first-child")
      .evaluateAll((spans) =>
        spans.map((span) => [span.textContent!, span.getClientRects().length] as const),
      )
    expect(
      lines.filter(([text, n]) => !/[:/]/.test(text) && n !== 1),
      `IPv4 broken or cut at ${width}`,
    ).toEqual([])
    if (width === 390) {
      // Its rows are one height; the IPv6 address takes lines of its own.
      const v4 = decisions.locator("[data-decision]").filter({
        has: page.locator("td:first-child > span:first-child", { hasNotText: /[:/]/ }),
      })
      expect(await v4.count()).toBeGreaterThan(8)
      expect(new Set(await rowHeights(v4)).size).toBe(1)
      expect(lines.find(([text]) => text === wide)![1]).toBeGreaterThan(1)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
  }
})

test("a stopped CrowdSec is a state with Start", async ({ page }) => {
  const mutations: Mutation[] = []
  await mock(page, { "/security/crowdsec/": { ...crowdsecEngine, active: false } }, mutations)
  await page.goto(CROWDSEC)
  await expect(head(page).getByText("stopped", { exact: true })).toBeVisible()
  await expect(view(page).locator("[data-slot=crowdsec-findings] [data-finding]")).toHaveCount(1)
  await finding(page, "stopped").getByRole("button", { name: "Start", exact: true }).click()
  await expect.poll(() => mutations.map((m) => m.path)).toContain("/systemd/crowdsec.service/start")
})

test("CrowdSec not installed says the distribution's step where its packages lack it", async ({
  page,
}) => {
  await mock(page, { "/security/crowdsec/": crowdsecMissing })
  await page.route("**/api/v1/packages/crowdsec", (route) =>
    route.fulfill({
      status: 404,
      json: { error: { code: "not_found", message: "No such package." } },
    }),
  )
  await page.goto(CROWDSEC)
  await expect(view(page).getByText("CrowdSec is not installed")).toBeVisible()
  const steps = view(page).locator("[data-slot=install-steps]")
  await expect(steps).toContainText("Rocky Linux 9")
  await expect(steps).toContainText("its own repository does")
  await expect(steps.locator("code")).toHaveText([
    "curl -s https://install.crowdsec.net | sudo sh",
    "sudo dnf install crowdsec",
  ])
  await expect(steps.getByRole("button", { name: "Copy sudo dnf install crowdsec" })).toBeVisible()
  // No Install that would end in "no package crowdsec available".
  await expect(view(page).getByRole("button", { name: /^Install/ })).toHaveCount(0)
})

test("CrowdSec in a container is named, not called absent", async ({ page }) => {
  await mock(page, {
    "/security/crowdsec/": { ...crowdsecMissing, install: undefined, container: "crowdsec-1" },
  })
  await page.goto(CROWDSEC)
  const notice = view(page).locator("[data-slot=crowdsec-container]")
  await expect(notice).toContainText("CrowdSec runs in a container")
  await expect(notice).toContainText("crowdsec-1")
  await expect(view(page).getByText("CrowdSec is not installed")).toHaveCount(0)
})

test("the Log opens on CrowdSec's unit when fail2ban's log cannot be looked up", async ({
  page,
}) => {
  await mock(page, { "/security/crowdsec/": crowdsecEngine })
  await page.route("**/api/v1/logs/source?*", (route) =>
    route.fulfill({
      status: 500,
      json: { error: { code: "internal", message: "the log roots are gone" } },
    }),
  )
  await page.goto("/security/intrusion?tab=log")
  await loaded(page)
  await expect(view(page).getByText("crowdsec.service").first()).toBeVisible()
  await expect(view(page).getByRole("button", { name: "Try again" })).toHaveCount(0)
})

test("a CrowdSec read that fails says so with a retry", async ({ page }) => {
  await mock(page, {})
  await page.route("**/api/v1/security/crowdsec/", (route) =>
    route.fulfill({
      status: 500,
      json: { error: { code: "internal", message: "cscli did not answer" } },
    }),
  )
  await page.goto(CROWDSEC)
  await expect(view(page).getByText("Cscli did not answer")).toBeVisible()
  await expect(view(page).getByRole("button", { name: "Try again" })).toBeVisible()
})

/* Suricata */

test.describe("Suricata on touch", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 800 } })

  test("a rule opens on its own screen and returns to the same signature", async ({ page }) => {
    await mock(page, { "/security/suricata/": suricataEngine })
    await page.route("**/api/v1/security/suricata/rules/2034647", (route) =>
      route.fulfill({ json: suricataRule }),
    )
    await page.goto(SURICATA)
    await loaded(page)
    const signature = view(page)
      .getByRole("table", { name: "Signatures that fired" })
      .locator('[data-sid="2034647"]')
    const trigger = signature.getByRole("button", { name: "Rule 2034647" })
    await trigger.tap()
    const rule = page.getByRole("dialog", { name: "Rule 2034647", exact: true })
    await expectPhoneScreen(rule, "task", 320, 800)
    await expect(rule.locator("pre")).toContainText("sid:2034647")
    await expect(rule.getByRole("link", { name: "2021-44228" })).toBeVisible()
    await (await expectPhoneBack(rule, "Close")).tap()
    await expect(trigger).toBeFocused()
    await expect(signature.locator("[aria-pressed]")).toHaveAttribute("aria-pressed", "false")
  })

  test("long signatures lead to their events and complete details at enlarged type", async ({
    page,
  }) => {
    const signature = "Suspicious inbound connection " + "destination.".repeat(12)
    const signatureId = 7100123
    const common = { signature, signatureId, severity: 1 }
    const alert = {
      ...suricata.alerts[0],
      ...common,
      srcIp: "2001:db8::1",
      srcPort: 45000,
      destIp: "2001:db8::2",
      destPort: 443,
    }
    await mock(page, {
      "/security/suricata/": {
        ...suricataEngine,
        signatures: [{ ...suricataEngine.signatures[0], ...common, count: 1 }],
        alerts: [alert],
      },
    })
    await page.goto(SURICATA)
    const signatures = view(page).getByRole("table", { name: "Signatures that fired" })
    const events = view(page).getByRole("table", { name: "Alert events" })
    const pick = signatures.getByRole("button", { name: signature })
    await expect(pick).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    for (const [width, size] of [
      [320, 100],
      [390, 200],
    ]) {
      await page.setViewportSize({ width, height: 830 })
      await page.evaluate((percent) => {
        document.documentElement.style.fontSize = `${percent}%`
      }, size)
      for (const table of [signatures, events]) {
        await expect
          .poll(() => table.evaluate((table) => table.scrollWidth - table.clientWidth))
          .toBeLessThanOrEqual(1)
      }
      await expect(signatures).toContainText("high")
      const row = pick.locator("span").first()
      await expect
        .poll(() =>
          row.evaluate((node) => node.clientHeight / parseFloat(getComputedStyle(node).lineHeight)),
        )
        .toBeLessThanOrEqual(2.1)
      await pick.tap()
      await expect(pick).toHaveAttribute("aria-pressed", "true")
      await expect(
        view(page).locator("[data-slot=suricata-events]").getByRole("status"),
      ).toContainText(signature)
      await events.getByRole("button", { name: signature }).tap()
      const details = page.getByRole("dialog", { name: "Alert 7100123 details" })
      await expect(details).toContainText(signature)
      await expect(details).toContainText("Rule 7100123 · high")
      await expect(details).toContainText("[2001:db8::1]:45000 → [2001:db8::2]:443")
      await expect
        .poll(() => details.evaluate((box) => box.scrollWidth - box.clientWidth))
        .toBeLessThanOrEqual(1)
      await page.keyboard.press("Escape")
      await expect(details).toHaveCount(0)
      await pick.tap()
      await expect(pick).toHaveAttribute("aria-pressed", "false")
    }
  })
})

test("Suricata opens on its line, its signatures and their events", async ({ page }) => {
  test.slow()
  await mock(page, { "/security/suricata/": suricataEngine })
  await page.route("**/api/v1/security/suricata/rules/2034647", (route) =>
    route.fulfill({ json: suricataRule }),
  )
  await page.goto(SURICATA)
  await loaded(page)

  await expect(head(page).locator("[data-fact=version]")).toHaveText("v7.0.10")
  await expect(head(page).locator("[data-fact=mode]")).toHaveText("IDS, watching")
  await expect(head(page).locator("[data-fact=iface]")).toHaveText("eth0")
  await expect(head(page).locator("[data-fact=rules]")).toHaveText("47,213 rules")
  await expect(head(page).locator("[data-fact=updated]")).toHaveText("rules 1 day old")
  await expect(head(page).locator("[data-fact=updated]")).not.toHaveClass(/text-warning/)
  await expect(view(page).locator("[data-slot=suricata-findings]")).toHaveCount(0)
  await expect(view(page).locator("[data-slot=bar-reading]")).toHaveCount(0)

  // Running with rules, the alerts come before the set-up.
  const order = await view(page)
    .locator("[data-slot=suricata-alerts], [data-slot=suricata-setup]")
    .evaluateAll((parts) => parts.map((p) => p.getAttribute("data-slot")))
  expect(order).toEqual(["suricata-alerts", "suricata-setup"])

  const signatures = view(page).getByRole("table", { name: "Signatures that fired" })
  const sigRows = signatures.locator("tbody tr")
  await expect(sigRows).toHaveCount(7)
  await expect(sigRows.first()).toContainText("ET SCAN Suspicious inbound to MSSQL port 1433")
  await expect(sigRows.first()).toContainText("61")
  const events = view(page).getByRole("table", { name: "Alert events" })
  const eventRows = events.locator("tbody tr")
  await expect(eventRows).toHaveCount(20)

  // A signature narrows the events to it, and "Every signature" lets them all back.
  const chosen = signatures.getByRole("button", { name: "ET SCAN NMAP -sS window 1024" })
  const selected = view(page).locator("[data-slot=suricata-events]")
  await expect(chosen).toHaveAttribute("aria-controls", (await selected.getAttribute("id"))!)
  await chosen.click()
  await expect(eventRows).toHaveCount(3)
  await expect(selected).toContainText("3 of 20")
  await expect(selected.getByRole("status")).toContainText("ET SCAN NMAP -sS window 1024 #2009582")
  await eventRows.first().getByRole("button").click()
  const event = page.getByRole("dialog", { name: "Alert 2009582 details" })
  await expect(event).toContainText("ET SCAN NMAP -sS window 1024")
  await expect(event).toContainText("Attempted Information Leak")
  await page.keyboard.press("Escape")
  await expect(event).toHaveCount(0)
  await expect(chosen).toHaveAttribute("aria-pressed", "true")
  await view(page).getByRole("button", { name: "Every signature" }).click()
  await expect(eventRows).toHaveCount(20)

  // One severity filter and one search serve both tables.
  await view(page)
    .getByRole("group", { name: "Severity" })
    .getByRole("button", { name: /^High/ })
    .click()
  await expect(sigRows).toHaveCount(2)
  await expect(eventRows).toHaveCount(4)
  await view(page)
    .getByRole("group", { name: "Severity" })
    .getByRole("button", { name: /^All/ })
    .click()
  await view(page).getByLabel("Search the alerts").fill("198.51.100.200")
  await expect(eventRows).toHaveCount(3)
  await expect(eventRows.first()).toContainText("GPL TELNET Bad Login")
  await view(page).getByLabel("Search the alerts").fill("")

  // A signature's rule is a press on its id: the text, sid and rev, and its references.
  await signatures.getByRole("button", { name: "Rule 2034647" }).click()
  const rule = page.locator("[data-slot=suricata-rule]")
  await expect(rule).toContainText("ET EXPLOIT Apache Log4j RCE Attempt")
  await expect(rule).toContainText("sid 2034647 rev 3")
  await expect(rule).toContainText("attempted-admin")
  await expect(rule.locator("pre")).toContainText('content:"${jndi:ldap"')
  await expect(rule).toContainText("/var/lib/suricata/rules/suricata.rules:31877")
  const reference = rule.getByRole("link", { name: "2021-44228" })
  await expect(reference).toHaveAttribute("href", "https://nvd.nist.gov/vuln/detail/CVE-2021-44228")
  // Links open where they are.
  await expect(reference).not.toHaveAttribute("target", /.+/)
})

test("each signature says its sources and when it was last seen; a time the log lacked is a dash", async ({
  page,
}) => {
  // The backend always counts sources and dates the newest alert: the plain
  // fixture shows figures in both columns, never the dash.
  await mock(page, { "/security/suricata/": suricata })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(SURICATA)
  await loaded(page)
  const signatures = view(page).getByRole("table", { name: "Signatures that fired" })
  const mssql = signatures.locator("tbody tr").filter({ hasText: "MSSQL" })
  await expect(mssql.locator("td").nth(3)).toHaveText("2")
  await expect(mssql.locator("td").nth(4)).toHaveText(/\bago$/)
  await expect(signatures.locator("tbody td", { hasText: /^—$/ })).toHaveCount(0)

  // An alert without a time is the one real gap: its Last is a dash.
  const undated = {
    ...suricata,
    topSignatures: suricata.topSignatures.map((s, i) =>
      i === 0 ? { ...s, lastSeen: undefined } : s,
    ),
  }
  await mock(page, { "/security/suricata/": undated })
  await page.reload()
  await loaded(page)
  await expect(mssql.locator("td").nth(4)).toHaveText("—")
  await expect(mssql.locator("td").nth(3)).toHaveText("2")
})

test("a rule no loaded file holds says why", async ({ page }) => {
  await mock(page, { "/security/suricata/": suricataEngine })
  await page.route("**/api/v1/security/suricata/rules/2010935", (route) =>
    route.fulfill({
      status: 404,
      json: { error: { code: "rule_not_found", message: "No loaded rule file holds it." } },
    }),
  )
  await page.goto(SURICATA)
  await view(page).getByRole("button", { name: "Rule 2010935" }).click()
  await expect(page.getByText(/No loaded rule file holds it: an update removed it/)).toBeVisible()
})

test("stale rules are amber on the line and a finding with Update", async ({ page }) => {
  const mutations: Mutation[] = []
  await mock(page, { "/security/suricata/": suricataStale }, mutations)
  await page.goto(SURICATA)
  await expect(head(page).locator("[data-fact=updated]")).toHaveText("rules 12 days old")
  await expect(head(page).locator("[data-fact=updated]")).toHaveClass(/text-warning/)
  await expect(finding(page, "stale-rules")).toContainText("The rules are 12 days old")
  await finding(page, "stale-rules").getByRole("button", { name: "Update", exact: true }).click()
  await expect.poll(() => mutations.map((m) => m.path)).toContain("/security/suricata/rules/update")
  // The job's output is under the findings.
  await expect(view(page).locator("[data-slot=suricata-findings]")).toContainText(
    "/security/suricata/rules/update",
  )
})

test("Suricata's set-up is a flow first while it is not running with rules", async ({ page }) => {
  test.slow()
  const mutations: Mutation[] = []
  await mock(page, { "/security/suricata/": suricataSettingUp }, mutations)
  await page.goto(SURICATA)
  await loaded(page)

  await expect(head(page).getByText("stopped", { exact: true })).toBeVisible()
  const ids = await view(page)
    .locator("[data-slot=suricata-findings] [data-finding]")
    .evaluateAll((rows) => rows.map((r) => r.getAttribute("data-finding")))
  expect(ids).toEqual(["stopped", "no-rules", "iface-missing"])
  await expect(finding(page, "iface-missing")).toContainText(
    "Suricata captures on eth1, which this server does not have",
  )
  // Choosing goes to the set-up, which comes straight after the findings while setting up.
  await expect(
    finding(page, "iface-missing").getByRole("link", { name: "Choose" }),
  ).toHaveAttribute("href", "#suricata-setup")
  const order = await view(page)
    .locator("[data-slot=suricata-view] > [data-slot]")
    .evaluateAll((parts) => parts.map((p) => p.getAttribute("data-slot")))
  expect(order).toEqual(["engine-head", "suricata-findings", "suricata-setup"])

  const setup = view(page).getByRole("table", { name: "Suricata's set-up" })
  await expect(setup.locator("[data-setting=rules]")).toContainText("0 rules")
  await expect(setup.locator("[data-setting=seeing]")).toContainText("no stats event read yet")
  await expect(setup.locator("[data-setting=service]")).toContainText("stopped")

  // The interface: chosen from what the host has, said where it is written, and moved after a confirm.
  await setup.getByRole("combobox", { name: "Interface to capture on" }).click()
  await expect(page.getByRole("option", { name: /^docker0/ })).toHaveAttribute("data-disabled", "")
  await page.getByRole("option", { name: /^ens4/ }).click()
  await setup.getByRole("button", { name: "Move" }).click()
  const dialog = page.getByRole("dialog", { name: "Capture on ens4" })
  await expect(dialog).toContainText("OPTIONS in /etc/sysconfig/suricata changes from eth1 to ens4")
  await expect(dialog).toContainText("suricata -T")
  expect(mutations).toHaveLength(0)
  await dialog.getByRole("button", { name: "Move", exact: true }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/security/suricata/interface")?.body)
    .toEqual({ interface: "ens4" })
  // The move is a job that has only started: its console says how it ends,
  // and the dialog says nothing "completed".
  await expect(view(page).getByText("/security/suricata/interface").first()).toBeVisible()
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "completed" })).toHaveCount(0)

  await setup.getByRole("button", { name: "Update" }).click()
  await expect.poll(() => mutations.map((m) => m.path)).toContain("/security/suricata/rules/update")
  await setup.getByRole("button", { name: "Start" }).click()
  await expect.poll(() => mutations.map((m) => m.path)).toContain("/security/suricata/start")

  // A Suricata that has written no log yet has no alerts section at all.
  await expect(view(page).locator("[data-slot=suricata-alerts]")).toHaveCount(0)
})

test("a log with nothing matched in it says so in place of the tables", async ({ page }) => {
  await mock(page, {
    "/security/suricata/": { ...suricataEngine, alerts: [], signatures: [], topSignatures: [] },
  })
  await page.goto(SURICATA)
  await expect(view(page).locator("[data-slot=suricata-alerts]")).toContainText(
    "Nothing matched in the part of /var/log/suricata/eve.json read.",
  )
  await expect(view(page).getByRole("table", { name: "Alert events" })).toHaveCount(0)
})

test("a configured interface the server does not have is named in the choice", async ({ page }) => {
  await mock(page, { "/security/suricata/": suricataSettingUp })
  await page.goto(SURICATA)
  await expect(view(page).getByRole("combobox", { name: "Interface to capture on" })).toContainText(
    "eth1, not on this server",
  )
})

test("an IPS Suricata says it drops, which events it dropped, and its queue", async ({ page }) => {
  await mock(page, { "/security/suricata/": suricataIps })
  await page.goto(SURICATA)
  await expect(head(page).locator("[data-fact=mode]")).toHaveText("IPS, dropping via nfqueue")
  const events = view(page).getByRole("table", { name: "Alert events" })
  await expect(events.getByRole("columnheader", { name: "Action" })).toBeVisible()
  await expect(events.locator("tbody tr").first()).toContainText("dropped")
  await expect(events.locator("tbody tr").nth(1)).toContainText("allowed")
  const queue = view(page).getByRole("table", { name: "Queue rules" })
  await expect(queue.locator("tbody tr")).toHaveCount(1)
  await expect(queue.locator("tbody tr")).toContainText("FORWARD")
  await expect(queue.locator("tbody tr")).toContainText("drops")
})

test("a Suricata log it may not read is a finding, with no empty tables", async ({ page }) => {
  await mock(page, {
    "/security/suricata/": {
      ...suricataEngine,
      alerts: [],
      signatures: [],
      topSignatures: [],
      logRefused: "it is outside the log roots this dashboard may read",
    },
  })
  await page.goto(SURICATA)
  await expect(finding(page, "eve-refused")).toContainText(
    "/var/log/suricata/eve.json is outside the logs this dashboard may read",
  )
  await expect(view(page).locator("[data-slot=suricata-alerts]")).toHaveCount(0)
})

test("an environment file systemd refuses is a row of the set-up, and only then", async ({
  page,
}) => {
  // The backend holds the interface change while the file stops the unit.
  const held = {
    ...suricataEngine.interfaces,
    editable: false,
    reason: "Held until the settings file systemd refuses is fixed.",
  }
  await mock(page, {
    "/security/suricata/": {
      ...suricataEngine,
      interfaces: held,
      refused: { path: "/etc/sysconfig/suricata", stops: true },
    },
  })
  await page.goto(SURICATA)
  const setup = view(page).getByRole("table", { name: "Suricata's set-up" })
  // By its name: the Service row's words name the settings file too.
  const named = (name: string) =>
    setup.getByRole("row").filter({ has: page.getByText(name, { exact: true }) })
  const row = named("Settings file")
  await expect(row).toContainText("/etc/sysconfig/suricata")
  // Running, it started before the file changed: it will not start again.
  await expect(row).toContainText("not valid UTF-8, so Suricata will not start again")
  // No move, whose restart systemd would refuse: the row says why.
  await expect(named("Captures on")).toContainText("Held until the settings file")
  await expect(view(page).getByRole("combobox", { name: "Interface to capture on" })).toHaveCount(0)
  await mock(page, {
    "/security/suricata/": {
      ...suricataEngine,
      active: false,
      activeSince: undefined,
      interfaces: held,
      refused: { path: "/etc/sysconfig/suricata", stops: true },
    },
  })
  await page.reload()
  await expect(row).toContainText("not valid UTF-8, so Suricata does not start")
  // No Start that systemd would refuse, in the set-up or Needs attention.
  const service = named("Service")
  await expect(service).toContainText("can start once the settings file is fixed")
  await expect(view(page).getByRole("button", { name: "Start" })).toHaveCount(0)
  await mock(page, { "/security/suricata/": suricataEngine })
  await page.reload()
  await expect(setup.getByRole("row").filter({ hasText: "Captures on" })).toHaveCount(1)
  await expect(named("Settings file")).toHaveCount(0)
})

test("Suricata not installed says the distribution's step", async ({ page }) => {
  await mock(page, { "/security/suricata/": suricataMissing })
  await page.route("**/api/v1/packages/suricata", (route) =>
    route.fulfill({
      status: 404,
      json: { error: { code: "not_found", message: "No such package." } },
    }),
  )
  await page.goto(SURICATA)
  await expect(view(page).getByText("Suricata is not installed")).toBeVisible()
  await expect(view(page).locator("[data-slot=install-steps]")).toContainText("bookworm-backports")
})

test("Suricata where its package is known installs from the page", async ({ page }) => {
  const mutations: Mutation[] = []
  await mock(page, { "/security/suricata/": suricataMissing }, mutations)
  await page.goto(SURICATA)
  await view(page).getByRole("button", { name: "Install suricata" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/packages/install")?.body)
    .toEqual({ packages: ["suricata"] })
})

test("a reader without the admin capability is told Suricata is an administrator's", async ({
  page,
}) => {
  await mock(page, {}, [], { session: viewer })
  await page.goto(SURICATA)
  await expect(
    view(page).getByText("Suricata's alerts need an administrator", { exact: true }),
  ).toBeVisible()
  await expect(view(page).locator("[data-slot=engine-head]")).toHaveCount(0)
  // CrowdSec's decisions are still read, with no release on them.
  await page.goto(CROWDSEC)
  await expect(view(page).locator("[data-slot=crowdsec-decisions] tbody tr").first()).toBeVisible()
  await expect(view(page).getByRole("button", { name: /^Release/ })).toHaveCount(0)
})

/* Shape */

/** Holds one read back until `release` is called. */
async function gate(page: Page, path: string) {
  let release = () => {}
  const open = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`**/api/v1${path}`, async (route) => {
    await open
    return route.fallback()
  })
  return release
}

for (const [name, path, url, data] of [
  ["CrowdSec", "/security/crowdsec/", CROWDSEC, crowdsecEngine],
  ["Suricata", "/security/suricata/", SURICATA, suricataEngine],
] as const) {
  test(`${name}'s line is where it will be before its read lands, and its rows one height`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await mock(page, { [path]: data })
    const release = await gate(page, path)
    await page.goto(url)
    await expect(head(page).getByText("reading", { exact: true })).toBeVisible()
    await risen(page)
    const before = await head(page).boundingBox()

    release()
    await expect(head(page).getByText("reading", { exact: true })).toHaveCount(0)
    await risen(page)
    const after = await head(page).boundingBox()
    expect([after!.x, after!.y, after!.width]).toEqual([before!.x, before!.y, before!.width])

    for (const table of await view(page).getByRole("table").all()) {
      const rows = table.locator("tbody tr")
      if ((await rows.count()) < 2) continue
      expect((await heights(rows)).size, (await table.getAttribute("aria-label")) ?? "").toBe(1)
    }
  })

  for (const width of [1280, 1720, 2000]) {
    test(`${name}'s sections share one left edge and one width at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 })
      await mock(page, { [path]: data })
      await page.goto(url)
      await loaded(page)
      await risen(page)
      const column = view(page).locator("[data-slot=crowdsec-view], [data-slot=suricata-view]")
      const parts = column.locator(":scope > *")
      const boxes = (await Promise.all((await parts.all()).map((p) => p.boundingBox()))).filter(
        (box) => box && box.height > 0,
      )
      expect(boxes.length).toBeGreaterThan(2)
      expect(new Set(boxes.map((box) => Math.round(box!.x))).size).toBe(1)
      expect(new Set(boxes.map((box) => Math.round(box!.width))).size).toBe(1)
    })
  }

  test(`${name} on a phone has no sideways scroll`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mock(page, {
      [path]: path === "/security/crowdsec/" ? crowdsecTrouble : suricataSettingUp,
    })
    await page.goto(url)
    await loaded(page)
    await risen(page)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  })
}

/* Accessibility: the axe gate opens fail2ban's view; these are the other two, every part drawn. */

for (const [name, path, url, data] of [
  ["CrowdSec", "/security/crowdsec/", CROWDSEC, crowdsecTrouble],
  ["Suricata", "/security/suricata/", SURICATA, suricataSettingUp],
  ["Suricata with alerts", "/security/suricata/", SURICATA, suricataIps],
] as const) {
  test(`axe finds nothing serious in ${name}'s view`, async ({ page }) => {
    test.setTimeout(60_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await mock(page, { [path]: data })
    await page.goto(url)
    await loaded(page)
    await risen(page)
    const { violations } = await new AxeBuilder({ page }).include("[role=tabpanel]").analyze()
    const serious = violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)
    expect(serious).toEqual([])
  })
}
