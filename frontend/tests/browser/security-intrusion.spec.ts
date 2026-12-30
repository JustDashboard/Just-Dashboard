import { choosePageView, openPageViews } from "./page-views"
import { expectPhoneScreen } from "./phone-screen"
import { expect, test, type Locator, type Page } from "@playwright/test"
import {
  blocks,
  crowdsec,
  crowdsecCapped,
  crowdsecEngine,
  crowdsecFlushed,
  fail2banMissingLog,
  fail2banOnRocky,
  jails,
  mockIntrusion,
  sshdBans,
  sshdPolicy,
  suricata,
  suricataEngine,
  viewer,
  type Mutation,
} from "./security-intrusion-fixture"
import { loaded } from "./network-fixture"
import { risen, stillFrame } from "./risen"
import { rowHeights } from "./row-heights"
import { expectPressBox } from "./press-box"
import { expectTextFits } from "./text-fit"

test.use({ viewport: { width: 1440, height: 900 } })

/**
 * Intrusion and SSH against a mocked API (`security-intrusion-fixture.ts`).
 *
 * Intrusion opens on its identity line and its page views, with the
 * Overview (findings, the three engine cards, every address anything
 * refuses) first and each installed engine a view in the address: the forms
 * send exactly what the routes take, a release asks before it deletes, a jail
 * is a page of its own, rows and cards are one height whatever they
 * hold, the line and controls hold still while the engines answer, and
 * an engine that is not installed is a card with its way to install it. The
 * SSH page is `security-ssh.spec.ts`; fail2ban's log and the auth log are
 * covered in `security-ui.spec.ts`.
 */

const PAGES = ["/security/intrusion", "/security/ssh"]

/** Neither CrowdSec nor Suricata is installed: fail2ban is the one engine there. */
const BARE = {
  "/security/crowdsec/": {
    installed: false,
    active: false,
    decisions: [],
    alerts: [],
    bouncers: [],
  },
  "/security/suricata/": {
    installed: false,
    active: false,
    mode: "ids",
    alerts: [],
    scanned: 0,
    bySeverity: [],
    topSignatures: [],
    logPath: "/var/log/suricata/eve.json",
  },
}

/**
 * Review screenshots, for the eyes the checks do not have. Written only when
 * asked for, into the directory named — never into the tree.
 */
test.describe("screenshots", () => {
  const dir = process.env.JD_NETWORK_SHOTS
  test.skip(!dir, "set JD_NETWORK_SHOTS to a directory to capture them")

  for (const width of [390, 1440]) {
    test.describe(`${width} wide`, () => {
      test.use({ viewport: { width, height: 1000 } })

      const shoot = async (page: import("@playwright/test").Page, name: string) => {
        await loaded(page)
        await stillFrame(page)
        await page.screenshot({ path: `${dir}/${name}-${width}.png`, fullPage: true })
        for (let part = 1; part <= 8; part++) {
          const moved = await page.locator("[data-slot=page]").evaluate((element) => {
            let parent = element.parentElement
            while (parent && !/auto|scroll/.test(getComputedStyle(parent).overflowY)) {
              parent = parent.parentElement
            }
            if (!parent || parent.scrollTop + parent.clientHeight >= parent.scrollHeight - 1)
              return false
            parent.scrollTop += parent.clientHeight - 80
            return true
          })
          if (!moved) break
          await stillFrame(page)
          await page.screenshot({ path: `${dir}/${name}-${width}-scroll-${part}.png` })
        }
      }

      for (const path of PAGES) {
        test(`${path} at ${width}`, async ({ page }) => {
          await mockIntrusion(page)
          await page.goto(path)
          await shoot(page, path.replace(/^\/security\//, ""))
        })
      }

      test(`intrusion without CrowdSec and Suricata at ${width}`, async ({ page }) => {
        await mockIntrusion(page, [], { overrides: BARE })
        await page.goto("/security/intrusion")
        await shoot(page, "intrusion-bare")
      })

      test(`ssh as a jump host, staged, at ${width}`, async ({ page }) => {
        await mockIntrusion(page)
        await page.goto("/security/ssh?tab=settings")
        await page.getByRole("button", { name: "Use it as a jump host" }).click()
        await page.getByRole("button", { name: /^build-box/ }).click()
        await page.getByRole("button", { name: /^office-nas/ }).click()
        await page.getByLabel("Another host").fill("10.0.0.5")
        await page.getByRole("button", { name: "Add" }).click()
        await shoot(page, "ssh-jump-host")
      })
    })
  }
})

/** No engine at all, and nothing refused. */
const NONE = {
  ...BARE,
  "/fail2ban/": { available: false, running: false, jails: [] },
  "/security/blocks": {
    entries: [],
    distinct: 0,
    duplicated: 0,
    covered: 0,
    communityOnly: 0,
    truncated: false,
    engines: [],
  },
}

const ENGINE_READS = [
  "/fail2ban/",
  "/security/crowdsec/",
  "/security/suricata/",
  "/security/blocks",
]

/** Holds the named reads back until `release` is called, then lets the mock answer them. */
async function gate(page: Page, paths: string[]) {
  let release = () => {}
  const open = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (paths.includes(path)) await open
    return route.fallback()
  })
  return release
}

const view = (page: Page) => page.getByRole("tabpanel")
/** A table's rows by their cells, so the last row's half-pixel border does not count. */
const tableHeights = async (rows: Locator) => new Set(await rowHeights(rows))

test("the page opens on its line, its strip and the Overview, with no picture", async ({
  page,
}) => {
  await mockIntrusion(page)
  await page.goto("/security/intrusion")
  await loaded(page)

  // No picture, no row of figures.
  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)

  const line = page.locator("[data-slot=intrusion-identity]")
  await expect(line).toContainText("Intrusion prevention")
  await expect(line).toContainText("3 engines watching")
  await expect(line).toContainText("9 addresses refused")
  const ban = line.getByRole("button", { name: "Ban an address" })
  await expect(ban).toBeVisible()
  await expect(ban).toHaveText("Ban")

  // The strip: the Overview first and chosen, each installed engine, the log.
  const strip = page.getByRole("tablist", { name: "Views of intrusion prevention" })
  await expect(strip.getByRole("tab")).toHaveText([
    "Overview",
    "fail2ban",
    "CrowdSec",
    "Suricata",
    "Log",
  ])
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true")

  // The engines: three cards, each with what it reads and what it holds as a figure.
  const engines = view(page).getByRole("list", { name: "Engines" })
  const rows = engines.locator("[data-slot=engine-row]")
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(0)).toContainText("the logs")
  await expect(rows.nth(0)).toContainText("2 banned now · 1 jail")
  // What an engine holds is the card's largest words, larger than its name.
  const figure = rows.nth(0).locator("[data-slot=engine-figure]")
  await expect(figure).toHaveText("2")
  const size = (node: Locator) => node.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
  expect(await size(figure)).toBeGreaterThan(await size(rows.nth(0).getByText("fail2ban").first()))
  await expect(rows.nth(1)).toContainText("logs and peers")
  await expect(rows.nth(1)).toContainText("8 decisions · 2 bouncers")
  await expect(rows.nth(2)).toContainText("only reads")
  // No arrow on a card (the standard's rule): nothing but the mark draws a
  // glyph, and nothing trails the name's column.
  const glyphs = await rows.evaluateAll((cards) =>
    cards.map((card) => {
      const head = card.querySelector("[data-slot=open-card] > div")!
      const strays = [...card.querySelectorAll("svg")].filter(
        (svg) => !head.firstElementChild!.contains(svg),
      )
      return [head.children.length, strays.length]
    }),
  )
  expect(glyphs).toEqual([
    [2, 0],
    [2, 0],
    [2, 0],
  ])
  // The section says no count: the line says how many watch.
  const enginesHead = view(page)
    .locator("[data-slot=panel-header]")
    .filter({ has: page.getByRole("heading", { name: "Engines", exact: true }) })
  await expect(enginesHead).toHaveCount(1)
  await expect(enginesHead.locator("[data-slot=panel-count]")).toHaveCount(0)
  // A card opens its engine's view.
  await rows.nth(1).click()
  await expect(page).toHaveURL(/\/security\/intrusion\?tab=crowdsec$/)
  await expect(view(page).locator("[data-slot=engine-head]")).toContainText("CrowdSec")
  await page.getByRole("tab", { name: "Overview" }).click()
  await expect(page).toHaveURL(/\/security\/intrusion$/)

  // The merged list is the Overview's main table.
  const blocked = view(page).getByRole("table", { name: "Blocked addresses" })
  await expect(blocked.locator("[data-slot=blocked-row]")).toHaveCount(4)
})

test("old addresses land where their view now lives", async ({ page }) => {
  await mockIntrusion(page)
  await page.goto("/security/intrusion?tab=blocked")
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true")
  await expect(view(page).getByRole("table", { name: "Blocked addresses" })).toBeVisible()
  await page.goto("/security/intrusion?tab=jails")
  await expect(page.getByRole("tab", { name: "fail2ban" })).toHaveAttribute("aria-selected", "true")
  await expect(view(page).getByRole("table", { name: "Jails" })).toBeVisible()
})

test("an engine that is not installed is a card among the engines, not a tab", async ({ page }) => {
  await mockIntrusion(page, [], { overrides: BARE })
  await page.goto("/security/intrusion")
  await expect(page.locator("[data-slot=intrusion-identity]")).toContainText("1 engine watching")
  const strip = page.getByRole("tablist", { name: "Views of intrusion prevention" })
  await expect(strip.getByRole("tab")).toHaveText(["Overview", "fail2ban", "Log"])
  const row = view(page).locator("[data-slot=engine-row][data-engine=suricata]")
  await expect(row).toContainText("not installed")
  // Install opens the engine's view on its install step, and the tab appears for it.
  await row.getByRole("button", { name: "Install" }).click()
  await expect(page).toHaveURL(/tab=suricata$/)
  await expect(page.getByRole("tab", { name: "Suricata" })).toHaveAttribute("aria-selected", "true")
  await expect(view(page).getByText("Suricata is not installed")).toBeVisible()
  // An address that names it opens it too.
  await page.goto("/security/intrusion?tab=crowdsec")
  await expect(page.getByRole("tab", { name: "CrowdSec" })).toHaveAttribute("aria-selected", "true")
})

/**
 * Each engine card's name and state word are whole and inside the card:
 * neither is cut to an ellipsis, and no word runs past the card's edge.
 */
const cardsFit = (cards: Locator) =>
  cards.evaluateAll((all) =>
    all.map((card) => {
      const edge = card.getBoundingClientRect()
      const name = card.querySelector<HTMLElement>(
        "[data-slot=open-card] button, [data-slot=closed-card] p",
      )!
      const words = [...card.querySelectorAll<HTMLElement>("[data-slot=status], p, button")]
      const status = card.querySelector<HTMLElement>("[data-slot=status] .truncate")
      return {
        cut: name.scrollWidth > name.clientWidth,
        // The state word is cut to an ellipsis rather than run out: whole too.
        cutStatus: status ? status.scrollWidth > status.clientWidth : false,
        out: words.filter((word) => word.getBoundingClientRect().right > edge.right + 0.5).length,
      }
    }),
  )

for (const width of [1280, 1240, 820, 390]) {
  test(`the line and the strip hold still while the engines answer, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockIntrusion(page)
    // A first visit learns which engines this host has.
    await page.goto("/security/intrusion")
    await openPageViews(page)
    await expect(page.getByRole("tab")).toHaveCount(5)

    const release = await gate(page, ENGINE_READS)
    await page.goto("/security/intrusion")
    const line = page.locator("[data-slot=intrusion-identity]")
    const strip = page.getByRole("tablist", { name: "Views of intrusion prevention" })
    // The strip is the last visit's while the reads are out.
    await openPageViews(page)
    await expect(strip.getByRole("tab")).toHaveCount(5)
    // The phone list is a separate screen. Read the cards and measure
    // the picker in the page under it with that screen closed.
    const picker = page.locator('[data-slot="page-view-picker"]')
    const compact = await picker.isVisible()
    if (compact) {
      await page.keyboard.press("Escape")
      await expect(picker).toBeFocused()
    }
    const controls = [line, compact ? picker : strip]
    await stillFrame(page)
    const before = await Promise.all(controls.map((part) => part.boundingBox()))
    const engines = view(page).getByRole("list", { name: "Engines" })
    const cards = engines.locator("[data-slot=engine-row]")
    const tableBefore = await engines.boundingBox()
    const waiting = await rowHeights(cards)

    release()
    await expect(line).toContainText("3 engines watching")
    await expect(cards.first()).toContainText("banned now")
    await stillFrame(page)
    const after = await Promise.all(controls.map((part) => part.boundingBox()))
    expect(after.map((box) => [box!.y, box!.height])).toEqual(
      before.map((box) => [box!.y, box!.height]),
    )
    // The engines are three cards of one height before and after.
    const tableAfter = await engines.boundingBox()
    expect([tableAfter!.y, tableAfter!.height]).toEqual([tableBefore!.y, tableBefore!.height])
    expect(new Set([...waiting, ...(await rowHeights(cards))]).size).toBe(1)
    // Three across once the section holds them (1240 is about the narrowest
    // that does), one above the other beside the rail on a tablet and on a
    // phone, every name and word whole.
    const tops = new Set(
      (await Promise.all((await cards.all()).map((card) => card.boundingBox()))).map((box) =>
        Math.round(box!.y),
      ),
    )
    expect(tops.size, "rows of cards").toBe(width >= 1240 ? 1 : 3)
    expect(await cardsFit(cards)).toEqual(Array(3).fill({ cut: false, cutStatus: false, out: 0 }))
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
  })
}

// A card is one height in every form it takes, not only beside its
// neighbours in a row, where the grid stretches them: one above the other on
// a phone, a watching card, a closed one (a reader's Suricata) and one that
// is not installed (with Install, 32px under a finger) are each as tall.
for (const touch of [false, true]) {
  test.describe(touch ? "under a finger" : "with a mouse", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: touch })

    test("an engine card is one height watching, closed and not installed", async ({ page }) => {
      const measure = async () => {
        await page.goto("/security/intrusion")
        const cards = view(page)
          .getByRole("list", { name: "Engines" })
          .locator("[data-slot=engine-row]")
        await expect(cards).toHaveCount(3)
        await expect(page.locator("[data-slot=intrusion-identity]")).toContainText("watching")
        await risen(page)
        await page.evaluate(() => document.fonts.ready)
        expect(await cardsFit(cards)).toEqual(
          Array(3).fill({ cut: false, cutStatus: false, out: 0 }),
        )
        return rowHeights(cards)
      }
      await mockIntrusion(page)
      const watching = await measure()
      await page.unrouteAll({ behavior: "ignoreErrors" })
      await mockIntrusion(page, [], { session: viewer })
      const closed = await measure()
      await expect(
        view(page).locator("[data-slot=engine-row][data-engine=suricata] [data-slot=closed-card]"),
      ).toBeVisible()
      await page.unrouteAll({ behavior: "ignoreErrors" })
      await mockIntrusion(page, [], { overrides: BARE })
      const absent = await measure()
      await expect(
        view(page).getByRole("button", { name: "Install Suricata", exact: true }),
      ).toBeVisible()
      expect(new Set([...watching, ...closed, ...absent]).size).toBe(1)
    })
  })
}

test("a reader's closed card stands on its neighbours' ground and names no state twice", async ({
  page,
}) => {
  await mockIntrusion(page, [], { session: viewer })
  await page.goto("/security/intrusion")
  const closed = view(page).locator("[data-slot=engine-row][data-engine=suricata]")
  await expect(closed).toContainText("administrators only")
  // Said once, in its body: its head carries no state beside the name.
  await expect(closed.locator("[data-slot=status]")).toHaveCount(0)
  await expect(closed.getByText("administrators only")).toHaveCount(1)
  // It opens nothing, and it arrives with the others on their ground.
  await expect(closed.getByRole("button")).toHaveCount(0)
  const ground = (row: Locator) =>
    row.evaluate((el) => {
      const box =
        el.querySelector("[data-slot=closed-card]") ??
        el.querySelector("[data-slot=open-card]")!.parentElement!
      return getComputedStyle(box).backgroundColor
    })
  const open = view(page).locator("[data-slot=engine-row][data-engine=crowdsec]")
  expect(await ground(closed)).toBe(await ground(open))
  await expect(closed.locator("[data-slot=blur-fade]")).toHaveCount(1)
})

test("a card with no figure says why, and one that protects nothing is muted", async ({ page }) => {
  const silent = {
    available: true,
    running: false,
    jails: [],
    error: "timed out",
    fault: { unit: "active", said: "timed out" },
  }
  await mockIntrusion(page, [], {
    overrides: { "/fail2ban/": silent, "/security/crowdsec/": crowdsecFlushed },
  })
  await page.route("**/api/v1/security/suricata/", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "internal", message: "eve.json unreadable" } }),
    }),
  )
  await page.goto("/security/intrusion")
  const card = (id: string) => view(page).locator(`[data-slot=engine-row][data-engine=${id}]`)
  await expect(card("fail2ban").locator("[data-slot=engine-note]")).toHaveText("open it to see why")
  await expect(card("suricata").locator("[data-slot=engine-note]")).toHaveText("open it to see why")
  // A CrowdSec that decides and drops nothing keeps its figure, muted.
  const figure = card("crowdsec").locator("[data-slot=engine-figure]")
  await expect(figure).toBeVisible()
  const ink = (node: Locator) => node.evaluate((el) => getComputedStyle(el).color)
  expect(await ink(figure)).toBe(await ink(card("crowdsec").getByText("reads logs and peers")))

  // Stopped, fail2ban bans nobody, and says so.
  await page.unrouteAll({ behavior: "ignoreErrors" })
  await mockIntrusion(page, [], {
    overrides: { "/fail2ban/": { ...silent, fault: { unit: "inactive" } } },
  })
  await page.reload()
  await expect(card("fail2ban").locator("[data-slot=engine-note]")).toHaveText(
    "bans nobody while stopped",
  )
})

test("a CrowdSec card's figure is its whole count, and a cut list's floor with a +", async ({
  page,
}) => {
  const figure = () =>
    view(page).locator("[data-slot=engine-row][data-engine=crowdsec] [data-slot=engine-figure]")
  // The engine's own count by origin: the community list and the lists too.
  await mockIntrusion(page, [], { overrides: { "/security/crowdsec/": crowdsecEngine } })
  await page.goto("/security/intrusion")
  await expect(figure()).toHaveText("15,914")
  // No count, and a list the read cut: what was listed is only the floor.
  await page.unrouteAll({ behavior: "ignoreErrors" })
  await mockIntrusion(page, [], {
    overrides: { "/security/crowdsec/": { ...crowdsecCapped, counts: undefined } },
  })
  await page.reload()
  await expect(figure()).toHaveText("60+")
  await expect(view(page).locator("[data-slot=engine-row][data-engine=crowdsec]")).toContainText(
    "60+ decisions",
  )
})

// fail2ban's view stands as it will before its status lands: its line, the
// day's counts under their head (whose Log is 32px under a finger) and the
// jails' head over grey rows, so the counts and the jails' head hold still as
// it answers, and the counts stand above the jails.
for (const touch of [false, true]) {
  test.describe(touch ? "fail2ban's view under a finger" : "fail2ban's view with a mouse", () => {
    test.use({
      viewport: touch ? { width: 390, height: 844 } : { width: 1280, height: 900 },
      hasTouch: touch,
    })

    test("its day counts and the jails' head hold still while fail2ban answers", async ({
      page,
    }) => {
      await mockIntrusion(page)
      const release = await gate(page, ["/fail2ban/"])
      await page.goto("/security/intrusion?tab=fail2ban")
      const counts = view(page).locator("[data-slot=day-counts]")
      const jailsHead = view(page).getByRole("heading", { name: "Jails", exact: true })
      await expect(counts).toBeVisible()
      await expect(jailsHead).toBeVisible()
      // The waiting rows say what is being read.
      await expect(
        view(page).getByRole("status").filter({ hasText: "Reading fail2ban" }),
      ).toHaveCount(1)
      await risen(page)
      const parts = [counts, counts.locator("[data-slot=panel-header]"), jailsHead]
      const before = await Promise.all(parts.map((part) => part.boundingBox()))

      release()
      const table = view(page).getByRole("table", { name: "Jails" })
      await expect(table).toBeVisible()
      await expect(view(page).locator("[data-slot=engine-head]")).toContainText("running")
      await risen(page)
      const after = await Promise.all(parts.map((part) => part.boundingBox()))
      expect(after.map((box) => [box!.y, box!.height])).toEqual(
        before.map((box) => [box!.y, box!.height]),
      )
      const countsBox = after[0]!
      expect(countsBox.y + countsBox.height).toBeLessThan((await table.boundingBox())!.y)
    })
  })
}

for (const width of [1280, 1720, 2000]) {
  test(`every view keeps one left edge and one width, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 })
    await mockIntrusion(page)
    await page.goto("/security/intrusion")
    await loaded(page)
    const edges = async () => {
      await risen(page)
      const boxes = await view(page)
        .locator(":scope > div > *")
        .evaluateAll((nodes) =>
          nodes
            .map((node) => node.getBoundingClientRect())
            .filter((box) => box.height > 0)
            .map((box) => [Math.round(box.left), Math.round(box.width)]),
        )
      return new Set(boxes.map((box) => box.join(":")))
    }
    expect(await edges()).toEqual(new Set([[...(await edges())][0]]))
    const overview = [...(await edges())][0]
    // The page's line stands on that column: one left edge down the page.
    const head = (await page.locator("[data-slot=intrusion-identity]").boundingBox())!
    const offset = (await page.locator("[data-slot=page-view-picker]").isVisible()) ? 0 : 200
    expect(
      Math.abs(Math.round(head.x + offset) - Number(overview.split(":")[0])),
    ).toBeLessThanOrEqual(1)
    await choosePageView(page, "fail2ban")
    await expect(view(page).getByRole("table", { name: "Jails" })).toBeVisible()
    const fail2ban = await edges()
    expect(fail2ban.size).toBe(1)
    // The same column whichever view is open, never wider than the page's measure.
    expect([...fail2ban][0]).toBe(overview)
    expect(Number(overview.split(":")[1])).toBeLessThanOrEqual(1440)
    // The log too: a pane on that column, not the sheet's edges (13 Dec 2026).
    const strip = page.locator("[data-slot=page-view-controls]")
    const stripBox = (await strip.boundingBox())!
    await choosePageView(page, "Log")
    await expect(view(page).getByLabel("Log lines")).toBeVisible()
    await risen(page)
    const pane = (await view(page).locator("[data-slot=pane]").first().boundingBox())!
    expect(`${Math.round(pane.x)}:${Math.round(pane.width)}`).toBe(overview)
    expect(await strip.boundingBox()).toEqual(stripBox)
  })
}

// While its source is found a log waits in the framed pane it will be, at the
// pane's place and size, so when the lines land no frame appears around them.
for (const path of ["/security/intrusion?tab=log", "/security/intrusion/jails/sshd?tab=log"]) {
  test(`a log waits in the pane it will be, on ${path}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await mockIntrusion(page)
    const release = await gate(page, ["/logs/source"])
    await page.goto(path)
    const pane = view(page).locator("[data-slot=pane]").first()
    await expect(pane).toBeVisible()
    await expect(pane.getByRole("status")).toContainText("Reading")
    await risen(page)
    const before = (await pane.boundingBox())!

    release()
    await expect(view(page).getByLabel("Log lines")).toBeVisible()
    await risen(page)
    const after = (await view(page).locator("[data-slot=pane]").first().boundingBox())!
    expect([after.x, after.y, after.width, after.height].map(Math.round)).toEqual(
      [before.x, before.y, before.width, before.height].map(Math.round),
    )
  })
}

// fail2ban answering "not installed" before CrowdSec does gives the Log no
// source yet: it waits in the pane all the same, rather than an empty view
// a frame then appears in.
test("the log waits in its pane while CrowdSec is read on a host without fail2ban", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockIntrusion(page, [], {
    overrides: { "/fail2ban/": { available: false, running: false, jails: [] } },
  })
  const release = await gate(page, ["/security/crowdsec/"])
  const fail2ban = page.waitForResponse((response) => response.url().endsWith("/api/v1/fail2ban/"))
  await page.goto("/security/intrusion?tab=log")
  await fail2ban
  const pane = view(page).locator("[data-slot=pane]").first()
  await expect(pane.getByRole("status")).toContainText("Reading")
  await risen(page)
  const before = (await pane.boundingBox())!

  release()
  await expect(view(page).getByLabel("Log lines")).toBeVisible()
  await risen(page)
  const after = (await view(page).locator("[data-slot=pane]").first().boundingBox())!
  expect([after.x, after.y, after.width, after.height].map(Math.round)).toEqual(
    [before.x, before.y, before.width, before.height].map(Math.round),
  )
})

// A count pressed on the fail2ban view narrows the Log once: cleared there,
// the Log opened again is the reader's, not narrowed by the press again.
test("a narrowing let go in the Log is not put back when the Log opens again", async ({ page }) => {
  const logs = await mockIntrusion(page)
  await page.goto("/security/intrusion?tab=fail2ban")
  const count = view(page).locator("[data-slot=day-count] button").first()
  await expect(count).toBeVisible()
  await count.click()
  await expect(page).toHaveURL(/tab=log/)
  await expect.poll(() => logs.sockets.at(-1)?.getAll("f").length ?? 0).toBeGreaterThan(0)

  await view(page).getByRole("button", { name: "Clear filters", exact: true }).click()
  await expect.poll(() => logs.sockets.at(-1)?.getAll("f")).toEqual([])
  await page.getByRole("tab", { name: "fail2ban" }).click()
  await expect(view(page).locator("[data-slot=day-count]").first()).toBeVisible()
  const opened = logs.sockets.length
  await page.getByRole("tab", { name: "Log" }).click()
  await expect(view(page).getByLabel("Log lines")).toBeVisible()
  await expect.poll(() => logs.sockets.length).toBeGreaterThan(opened)
  expect(logs.sockets.at(-1)?.getAll("f")).toEqual([])
  await expect(view(page).getByRole("button", { name: "Clear filters", exact: true })).toHaveCount(
    0,
  )
})

// The jail's bans wait as the table they will be, as many rows as fail2ban's
// status says it holds (or the line that says there are none), so Policy and
// What it does stand where they will when the list lands.
/** The jail's status and bans, holding `count` addresses. */
function heldBans(count: number) {
  const bans = Array.from({ length: count }, (_, index) => ({
    ...sshdBans.bans[index % 2],
    ip: `203.0.113.${20 + index}`,
  }))
  return {
    "/fail2ban/": {
      ...jails,
      jails: [{ ...jails.jails[0], currentlyBanned: count, bannedIps: bans.map((ban) => ban.ip) }],
    },
    "/fail2ban/sshd/bans": { ...sshdBans, bans },
  }
}

/** Where the heads under the bans stand. */
async function headsUnderBans(page: Page) {
  const heads = view(page)
    .locator("[data-slot=panel-header]")
    .filter({ has: page.getByRole("heading", { name: /^(Policy|What it does)$/ }) })
  await expect(heads).toHaveCount(2)
  return (await heads.evaluateAll((all) => all.map((head) => head.getBoundingClientRect().y))).map(
    Math.round,
  )
}

for (const width of [1280, 2000, 390]) {
  for (const count of [0, 1, 4, 20]) {
    test(`a jail's ${count} bans are read without moving what is under them, at ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1000 })
      await mockIntrusion(page, [], { overrides: heldBans(count) })
      const release = await gate(page, ["/fail2ban/sshd/bans"])
      await page.goto("/security/intrusion/jails/sshd")
      const banned = view(page)
      if (count > 0) await expect(banned.locator("[data-slot=ban-row-waiting]")).toHaveCount(count)
      else await expect(banned.getByText("Nobody is banned right now.")).toBeVisible()
      await expect(page.getByRole("button", { name: "Tune", exact: true })).toBeVisible()
      // The policy, asked with the bans, has landed: only the bans are out.
      await expect(view(page).locator("[data-slot=loading-rows]")).toHaveCount(0)
      await risen(page)
      await page.evaluate(() => document.fonts.ready)
      const before = await headsUnderBans(page)

      const landed = page.waitForResponse((response) =>
        response.url().endsWith("/api/v1/fail2ban/sshd/bans"),
      )
      release()
      await landed
      await expect(banned.locator("[data-slot=ban-row]")).toHaveCount(count)
      await expect(banned.locator("[data-slot=ban-row-waiting]")).toHaveCount(0)
      await risen(page)
      expect(await headsUnderBans(page)).toEqual(before)
    })
  }
}

// Before fail2ban's status and the jail's policy answer, the Overview is one
// waiting block: they decide what needs attention, which stands over every
// section. Once they have, the sections stand where they stay, the bans
// waiting under their head as the table they will be.
for (const width of [1280, 2000]) {
  test(`a jail's Overview waits as one block until what needs attention is known, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 })
    await mockIntrusion(page, [], { overrides: heldBans(4) })
    const bansOut = await gate(page, ["/fail2ban/sshd/bans"])
    const policyOut = await gate(page, ["/fail2ban/sshd/policy"])
    const statusOut = await gate(page, ["/fail2ban/"])
    await page.goto("/security/intrusion/jails/sshd")
    await expect(view(page).getByRole("status")).toContainText("Reading sshd")
    await expect(view(page).locator("[data-slot=panel-header]")).toHaveCount(0)

    // The status alone: the policy decides findings too, so still one block.
    const asked = page.waitForRequest((request) => request.url().endsWith("/fail2ban/sshd/policy"))
    statusOut()
    await asked
    // Fixed wait for a non-event: the view keeps waiting as one block.
    await page.waitForTimeout(500)
    await expect(view(page).getByRole("status")).toContainText("Reading sshd")
    await expect(view(page).locator("[data-slot=panel-header]")).toHaveCount(0)

    policyOut()
    await expect(view(page).locator("[data-slot=ban-row-waiting]")).toHaveCount(4)
    await expect(view(page).locator("[data-slot=loading-rows]")).toHaveCount(0)
    // The policy's drift is a finding, over every section.
    await expect(view(page).locator("[data-slot=finding-list]")).toBeVisible()
    await risen(page)
    await page.evaluate(() => document.fonts.ready)
    const before = await headsUnderBans(page)

    bansOut()
    await expect(view(page).locator("[data-slot=ban-row]")).toHaveCount(4)
    await risen(page)
    expect(await headsUnderBans(page)).toEqual(before)
  })
}

/**
 * A clock the test moves: the page's timers fire only when it says so, so a
 * state a hold lets go of after a while is one the test can stay in.
 */
async function holdClock(page: Page) {
  const now = Date.now()
  await page.clock.install({ time: new Date(now) })
  await page.clock.pauseAt(new Date(now + 1_000))
}

// A policy that hangs does not keep the Overview behind it: as any hold, the
// block lets go a while after the jail arrives (HOLD_AT_MOST_MS, 4s), the
// policy waiting in its own place.
test("a jail's Overview lets go of a policy that does not answer", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 })
  await mockIntrusion(page)
  await page.route("**/api/v1/fail2ban/sshd/policy", () => new Promise(() => {}))
  await holdClock(page)
  const asked = page.waitForRequest((request) => request.url().endsWith("/fail2ban/sshd/policy"))
  await page.goto("/security/intrusion/jails/sshd")
  await asked
  // Fixed wait for a non-event: the view keeps waiting as one block.
  await page.waitForTimeout(500)
  await expect(view(page).getByRole("status")).toContainText("Reading sshd")
  await expect(page.getByRole("heading", { name: "Banned now" })).toHaveCount(0)
  await page.clock.runFor(4_100)
  await expect(page.getByRole("heading", { name: "Banned now" })).toBeVisible()
  await expect(view(page).locator("[data-slot=ban-row]")).toHaveCount(2)
  const policy = view(page)
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Policy", exact: true }) })
  await expect(policy.locator("[data-slot=loading-rows]")).toBeVisible()
})

// A policy that could not be read opens the Overview too, and says so under
// Policy; What it does is the policy's, so no head stands over nothing.
test("a jail's Overview opens on a policy that failed, without What it does", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 })
  await mockIntrusion(page)
  await page.route("**/api/v1/fail2ban/sshd/policy", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "internal", message: "fail2ban did not answer." } }),
    }),
  )
  // The clock held: the failure opens it, not the hold running out.
  await holdClock(page)
  await page.goto("/security/intrusion/jails/sshd")
  await expect(page.getByRole("heading", { name: "Banned now" })).toBeVisible()
  await expect(view(page).getByText("The policy could not be read.")).toBeVisible()
  await expect(page.getByRole("heading", { name: "What it does" })).toHaveCount(0)
})

// The reader's own address decides a finding too ("Your address is banned
// here"): the block waits for it with the status and the policy.
test("a jail's Overview waits for the reader's own address", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 })
  await mockIntrusion(page)
  const release = await gate(page, ["/exposure"])
  await holdClock(page)
  const policy = page.waitForResponse((response) =>
    response.url().endsWith("/api/v1/fail2ban/sshd/policy"),
  )
  await page.goto("/security/intrusion/jails/sshd")
  await policy
  // Fixed wait for a non-event: the view keeps waiting as one block.
  await page.waitForTimeout(500)
  await expect(view(page).getByRole("status")).toContainText("Reading sshd")
  await expect(page.getByRole("heading", { name: "Banned now" })).toHaveCount(0)
  release()
  await expect(page.getByRole("heading", { name: "Banned now" })).toBeVisible()
})

// A jail holding more than a window of rows waits on a window of them: what
// stands under the table is out of sight before and after the list lands.
test("a jail's many bans wait on a window of rows", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockIntrusion(page, [], { overrides: heldBans(60) })
  const release = await gate(page, ["/fail2ban/sshd/bans"])
  await page.goto("/security/intrusion/jails/sshd")
  const waiting = view(page).locator("[data-slot=ban-row-waiting]")
  await expect(waiting).toHaveCount(Math.ceil(900 / 40))
  const below = async () => (await headsUnderBans(page)).every((y) => y > 900)
  expect(await below()).toBe(true)
  release()
  await expect(view(page).locator("[data-slot=ban-row]")).toHaveCount(60)
  expect(await below()).toBe(true)
})

// A reader cannot install a package: an absent engine's card opens the view
// that names it, and the finding's button says Open, not Install.
test("a reader is offered no Install", async ({ page }) => {
  await mockIntrusion(page, [], { session: viewer, overrides: NONE })
  await page.goto("/security/intrusion")
  await expect(page.locator("[data-slot=intrusion-identity]")).toContainText("No engine installed")
  await expect(view(page).getByRole("button", { name: /^Install\b/ })).toHaveCount(0)
  const cards = view(page).getByRole("list", { name: "Engines" }).locator("[data-slot=engine-row]")
  await expect(cards.filter({ hasText: "not on this server" })).toHaveCount(2)
  expect(new Set(await rowHeights(cards)).size).toBe(1)
  const open = view(page).locator("[data-slot=finding-list]").getByRole("button", { name: "Open" })
  await open.click()
  await expect(page.getByRole("tab", { name: "fail2ban" })).toHaveAttribute("aria-selected", "true")
  await expect(view(page).getByText("fail2ban is not installed")).toBeVisible()
  await expect(view(page).getByRole("button", { name: /^Install\b/ })).toHaveCount(0)
})

test("the findings say what is wrong and offer what fixes it", async ({ page }) => {
  const mutations: Mutation[] = []
  await mockIntrusion(page, mutations, {
    overrides: {
      "/fail2ban/": {
        available: true,
        running: true,
        version: "1.0.2",
        jails: [
          {
            name: "sshd",
            currentlyFailed: 0,
            totalFailed: 0,
            currentlyBanned: 0,
            totalBanned: 0,
            bannedIps: [],
            fileList: ["/var/log/auth.log"],
            missing: ["/var/log/auth.log"],
          },
        ],
      },
      "/security/crowdsec/": crowdsecFlushed,
    },
  })
  await page.goto("/security/intrusion")
  const findings = view(page)
    .locator("[data-slot=finding-list] li")
    .filter({ hasText: "reads nothing" })
  await expect(findings.first()).toContainText("/var/log/auth.log is not on this host")
  await expect(view(page)).toContainText("CrowdSec decides and nothing enforces it")
  await expect(page.getByRole("tab", { name: /Overview/ })).toContainText("2")
  // The jail's finding points it at the journal, through the server's tested write.
  await view(page).getByRole("button", { name: "Read the journal" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/fail2ban/sshd/journal")?.method)
    .toBe("POST")
})

test("your own address blocked is the first finding, marked in the list and never offered a block", async ({
  page,
}) => {
  await mockIntrusion(page, [], {
    overrides: {
      "/security/blocks": {
        ...blocks,
        entries: [
          ...blocks.entries,
          {
            value: "100.110.34.0/24",
            range: true,
            engines: ["crowdsec"],
            sources: [{ engine: "crowdsec", ref: "21", detail: "manual", origin: "cscli" }],
          },
        ],
      },
    },
  })
  await page.goto("/security/intrusion")
  await expect(view(page)).toContainText("Your address is blocked")
  await expect(view(page)).toContainText("100.110.34.9 is held by CrowdSec.")
  const mine = view(page).locator("[data-slot=blocked-row]").filter({ hasText: "100.110.34.0/24" })
  await expect(mine.getByText("your address", { exact: true })).toBeVisible()
  await mine.getByRole("button", { name: "Actions for 100.110.34.0/24" }).click()
  await expect(page.getByRole("menuitem", { name: "Release from CrowdSec" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Block for good" })).toHaveCount(0)

  // On a phone the mark leads the second line, and the range above it is whole.
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(mine.locator("[data-slot=tag]")).toBeHidden()
  await expect(mine.getByText("your address ·", { exact: false })).toBeVisible()
  const fits = await mine
    .locator("td")
    .first()
    .evaluate((cell) => {
      const line = cell.firstElementChild as HTMLElement
      const edge = line.getBoundingClientRect().right
      return [...line.querySelectorAll("*")].every(
        (child) => child.getBoundingClientRect().right <= edge + 0.5,
      )
    })
  expect(fits).toBe(true)
})

// The reader's mark and the entire address must fit even in a laptop's narrow column.
for (const [held, client] of [
  ["100.110.34.0/24", "100.110.34.9"],
  ["2001:db8:bad:feed::1", "2001:db8:bad:feed::1"],
] as const) {
  test(`the mark beside ${held} is whole at a laptop's widths`, async ({ page }) => {
    await mockIntrusion(page, [], {
      overrides: {
        "/exposure": {
          grade: "tailscale",
          summary: "Reachable only from your tailnet. Nothing is exposed to the internet.",
          allowlist: [],
          interfaces: ["tailscale0"],
          client,
        },
        "/security/blocks": {
          ...blocks,
          entries: [
            ...blocks.entries,
            {
              value: held,
              range: held.includes("/"),
              engines: ["crowdsec"],
              sources: [{ engine: "crowdsec", ref: "21", detail: "manual", origin: "cscli" }],
            },
          ],
        },
      },
    })
    const mine = view(page).locator("[data-slot=blocked-row]").filter({ hasText: "your address" })
    for (const width of [1280, 1366, 1440, 1536]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto("/security/intrusion")
      const tag = mine.locator("[data-slot=tag]", { hasText: "your address" })
      await expect(tag).toBeVisible()
      await risen(page)
      await page.evaluate(() => document.fonts.ready)
      const address = mine.locator("td").first().getByText(held, { exact: true })
      await address.scrollIntoViewIfNeeded()
      await expectTextFits(address)
      const fit = await mine
        .locator("td")
        .first()
        .evaluate((cell) => {
          const box = cell.getBoundingClientRect()
          const right = box.right - parseFloat(getComputedStyle(cell).paddingRight)
          const tag = cell.querySelector<HTMLElement>("[data-slot=tag]")!
          // Every hover over the address, the address's own mark's too.
          const titles = [...cell.querySelectorAll<HTMLElement>("[title]")]
            .filter((node) => !node.closest("[data-slot=tag]"))
            .map((node) => node.title)
          return {
            tag: tag.getBoundingClientRect().right <= right + 0.5,
            wholeTag: tag.scrollWidth <= tag.clientWidth,
            titles,
          }
        })
      // The hover says the whole range or address and where it is: the
      // address's own mark would otherwise stand over it with only the place.
      expect(fit, `${width}`).toEqual({ tag: true, wholeTag: true, titles: expect.any(Array) })
      expect(fit.titles.length, "the line and its mark").toBe(2)
      for (const title of fit.titles) expect(title.startsWith(`${held}, `), title).toBe(true)
    }
  })
}

test("your own address's Release is offered only where it can act, and a refused one reads the list again", async ({
  page,
}) => {
  const held = (sources: { engine: string; ref: string }[]) => ({
    "/security/blocks": {
      ...blocks,
      entries: [
        ...blocks.entries,
        {
          value: "100.110.34.0/24",
          range: true,
          engines: sources.map((source) => source.engine),
          sources,
        },
      ],
    },
  })
  const byCrowdSec = held([{ engine: "crowdsec", ref: "21" }])
  // An administrator without destructive cannot release a CrowdSec decision:
  // the finding offers nothing rather than a Release that would be refused.
  const narrowed = {
    ...viewer,
    capabilities: ["read", "service.control", "file.write", "terminal", "system.admin"],
    user: { ...viewer.user, username: "operator", role: "admin" },
  }
  const yours = () =>
    view(page).locator("[data-slot=finding-list] li").filter({ hasText: "Your address is blocked" })
  const mutations: Mutation[] = []
  await mockIntrusion(page, mutations, { session: narrowed, overrides: byCrowdSec })
  await page.goto("/security/intrusion")
  await expect(yours()).toBeVisible()
  await expect(yours().getByRole("button", { name: "Release", exact: true })).toHaveCount(0)

  // Held by a jail alone, the same account releases it.
  await page.unrouteAll({ behavior: "ignoreErrors" })
  await mockIntrusion(page, mutations, {
    session: narrowed,
    overrides: held([{ engine: "fail2ban", ref: "sshd" }]),
  })
  await page.reload()
  await yours().getByRole("button", { name: "Release", exact: true }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/fail2ban/sshd/unban")?.body)
    .toEqual({ ip: "100.110.34.0/24" })

  // A release the server refuses says why and still reads the list again,
  // from the finding and from the row's menu alike.
  await page.unrouteAll({ behavior: "ignoreErrors" })
  await mockIntrusion(page, mutations, {
    overrides: byCrowdSec,
    refuse: {
      "DELETE /security/crowdsec/decisions/21": {
        status: 502,
        code: "crowdsec_failed",
        message: "cscli could not reach the local API",
      },
    },
  })
  let reads = 0
  page.on("request", (request) => {
    if (request.method() === "GET" && new URL(request.url()).pathname.endsWith("/security/blocks"))
      reads++
  })
  await page.reload()
  const refused = async () => {
    const dialog = page.getByRole("dialog", { name: "Release 100.110.34.0/24" })
    await expect(dialog).toBeVisible()
    // Settled before the press: the open itself reads the list again.
    await page.waitForLoadState("networkidle")
    const before = reads
    await dialog.getByRole("button", { name: "Release", exact: true }).click()
    await expect(
      page.locator("[data-sonner-toast]").filter({ hasText: "could not reach the local API" }),
    ).toHaveCount(1)
    await expect.poll(() => reads).toBeGreaterThan(before)
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await page.locator("[data-sonner-toast]").getByRole("button", { name: /close/i }).click()
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0)
  }
  await yours().getByRole("button", { name: "Release", exact: true }).click()
  await refused()
  const mine = view(page).locator("[data-slot=blocked-row]").filter({ hasText: "100.110.34.0/24" })
  await mine.getByRole("button", { name: "Actions for 100.110.34.0/24" }).click()
  await page.getByRole("menuitem", { name: "Release from CrowdSec" }).click()
  await refused()
})

test("a jail holding your own address marks it, whole on a phone, every row one height", async ({
  page,
}) => {
  await mockIntrusion(page, [], {
    overrides: {
      "/fail2ban/sshd/bans": {
        ...sshdBans,
        bans: [...sshdBans.bans, { ...sshdBans.bans[0], ip: "100.110.34.9" }],
      },
    },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/security/intrusion/jails/sshd")
  const rows = page.getByRole("table", { name: "Banned addresses" }).locator("[data-slot=ban-row]")
  const mine = rows.filter({ hasText: "100.110.34.9" })
  await expect(rows).toHaveCount(3)
  // At a desk the mark stands beside the address.
  await expect(mine.locator("[data-slot=tag]", { hasText: "your address" })).toBeVisible()

  // On a phone it leads the row's second line, where it is never cut.
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(mine.locator("[data-slot=tag]")).toBeHidden()
  await expect(mine.getByText("your address ·", { exact: false })).toBeVisible()
  // The address is whole, and so is the mark: only the line's tail may be cut.
  const whole = await mine
    .locator("td")
    .first()
    .evaluate((cell) => {
      const [line, second] = [...cell.children] as HTMLElement[]
      const mark = second.querySelector<HTMLElement>(".text-destructive")!
      return (
        line.scrollWidth <= line.clientWidth + 1 &&
        mark.getBoundingClientRect().right <= second.getBoundingClientRect().right + 0.5
      )
    })
  expect(whole).toBe(true)
  expect(new Set(await rowHeights(rows)).size).toBe(1)
})

// A jail's page stands on the frame every Security page shares: its line,
// its controls below that line, and its Overview and Log in the same column.
// When the panel has room, the policy sits beside the bans, the two heads'
// rules level on a mouse and under a finger, and the bans keep their desk
// form. Otherwise the table spans the whole column above the policy.
for (const [width, touch] of [
  [1280, false],
  [1536, false],
  [1720, false],
  [1720, true],
  [2000, false],
] as const) {
  test.describe(`a jail's page at ${width}${touch ? " under a finger" : ""}`, () => {
    test.use({ viewport: { width, height: 1000 }, hasTouch: touch })

    test("keeps one left edge and one width, its paired heads level", async ({ page }) => {
      await mockIntrusion(page, [], {
        overrides: {
          "/fail2ban/sshd/bans": {
            ...sshdBans,
            bans: [...sshdBans.bans, { ...sshdBans.bans[0], ip: "100.110.34.9" }],
          },
        },
      })
      await page.goto("/security/intrusion/jails/sshd")
      await loaded(page)
      const banned = page.getByRole("table", { name: "Banned addresses" })
      await expect(banned.locator("[data-slot=ban-row]")).toHaveCount(3)
      // Tune is an administrator's, and stands in the Policy head.
      await expect(page.getByRole("button", { name: "Tune", exact: true })).toBeVisible()
      await risen(page)
      await page.evaluate(() => document.fonts.ready)

      const edge = (box: { x: number; width: number } | null) =>
        `${Math.round(box!.x)}:${Math.round(box!.width)}`
      const head = (await page.locator("[data-slot=jail-identity]").boundingBox())!
      const controls = page.locator("[data-slot=page-view-controls]")
      const controlsBox = (await controls.boundingBox())!
      expect(controlsBox.x).toBe(head.x)
      const compact = width === 1280
      if (compact)
        await expect(controls.locator("[data-slot=page-view-picker]")).toContainText("Overview")
      else
        await expect(page.getByRole("tablist", { name: "Views of sshd" })).toHaveAttribute(
          "aria-orientation",
          "vertical",
        )
      const column = edge({
        x: head.x + (compact ? 0 : 200),
        width: head.width - (compact ? 0 : 200),
      })
      const blocks = await view(page)
        .locator(":scope > div > *")
        .evaluateAll((nodes) =>
          nodes
            .map((node) => node.getBoundingClientRect())
            .filter((box) => box.height > 0)
            .map((box) => `${Math.round(box.left)}:${Math.round(box.width)}`),
        )
      expect(blocks.length).toBeGreaterThan(1)
      expect(new Set(blocks)).toEqual(new Set([column]))
      expect(head.width).toBeLessThanOrEqual(1640 - 64)

      const sections = ["Banned now", "Policy"].map((name) =>
        view(page)
          .locator("[data-slot=panel-header]")
          .filter({ has: page.getByRole("heading", { name, exact: true }) }),
      )
      const [bans, policy] = await Promise.all(sections.map((section) => section.boundingBox()))
      if (width >= 1720) {
        // Beside each other, and the two rules one line.
        expect(bans!.x + bans!.width).toBeLessThan(policy!.x)
        expect(Math.round(policy!.y + policy!.height)).toBe(Math.round(bans!.y + bans!.height))
        expect(Math.round(policy!.height)).toBe(Math.round(bans!.height))
      } else {
        expect(policy!.y).toBeGreaterThan(bans!.y + bans!.height)
        expect(Math.round(policy!.width)).toBe(Math.round(bans!.width))
      }
      // The bans' desk form wherever the page stands: Since, the count, the
      // mark beside the address.
      await expect(banned.getByRole("columnheader", { name: "Since" })).toBeVisible()
      await expect(
        banned
          .locator("[data-slot=ban-row]")
          .filter({ hasText: "100.110.34.9" })
          .locator("[data-slot=tag]"),
      ).toBeVisible()

      // The Log stays on the same column, and the controls stay in place.
      await choosePageView(page, "Log")
      await expect(view(page).getByLabel("Log lines")).toBeVisible()
      await risen(page)
      expect(edge(await view(page).locator("[data-slot=pane]").first().boundingBox())).toBe(column)
      expect(await controls.boundingBox()).toEqual(controlsBox)
    })
  })
}

test("passwords on SSH with no jail watching it is a finding that goes to the setting", async ({
  page,
}) => {
  await mockIntrusion(page, [], {
    overrides: {
      ...BARE,
      "/fail2ban/": {
        ...jails,
        jails: [
          { ...jails.jails[0], name: "nginx-http-auth", fileList: ["/var/log/nginx/error.log"] },
        ],
      },
    },
  })
  await page.goto("/security/intrusion")
  await expect(view(page)).toContainText("SSH takes passwords and no jail watches it")
  await expect(view(page).getByRole("link", { name: "Turn off passwords" })).toHaveAttribute(
    "href",
    "/security/ssh?setting=passwordauthentication",
  )
})

test("CrowdSec reads its decisions, alerts and bouncers", async ({ page }) => {
  await mockIntrusion(page)
  await page.goto("/security/intrusion?tab=crowdsec")
  const section = view(page)

  const head = section.locator("[data-slot=engine-head]")
  // The claim is the verdict's: the engine running is not what the head says.
  await expect(head.getByText("enforcing", { exact: true })).toBeVisible()
  // An engine that enforces has nothing to fix, and no reading lines say it does.
  await expect(section.locator("[data-slot=crowdsec-findings]")).toHaveCount(0)
  await expect(section.locator("[data-slot=reading-line]")).toHaveCount(0)

  // The origin is said in words, and the community list is the one CAPI means.
  const rows = section.getByRole("table", { name: "Decisions in force" }).locator("tbody tr")
  await expect(rows).toHaveCount(8)
  await expect(rows.filter({ hasText: "203.0.113.141" })).toContainText("community")
  await expect(rows.filter({ hasText: "192.0.2.77" })).toContainText("by hand")
  await expect(rows.filter({ hasText: "203.0.113.9" })).toContainText("this server")
  await expect(rows.filter({ hasText: "203.0.113.0/24" })).toContainText("range")

  const who = section.getByRole("group", { name: "Who decided" })
  await who.getByRole("button", { name: /^This server/ }).click()
  await expect(rows).toHaveCount(2)
  await who.getByRole("button", { name: /^By hand/ }).click()
  await expect(rows).toHaveCount(1)
  await who.getByRole("button", { name: /^Lists/ }).click()
  await expect(rows).toHaveCount(5)

  const alerts = section.getByRole("table", { name: "Alerts this server raised" })
  await expect(alerts.locator("tbody tr")).toHaveCount(6)
  const bouncers = section.getByRole("table", { name: "Bouncers" })
  await expect(bouncers.getByText("firewall-bouncer-nftables", { exact: true })).toBeVisible()
  await expect(bouncers.getByText("caddy-bouncer", { exact: true })).toBeVisible()
  await expect(
    bouncers.locator("tbody tr").filter({ hasText: "firewall-bouncer-nftables" }),
  ).toContainText("every port")
  await expect(bouncers.locator("tbody tr").filter({ hasText: "caddy-bouncer" })).toContainText(
    "HTTP",
  )
})

for (const width of [1280, 390]) {
  test(`a decision, a blocked address and an alert are one height whatever they hold, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockIntrusion(page)
    await page.goto("/security/intrusion?tab=crowdsec")
    await loaded(page)
    // 192.0.2.77 was added by hand and has no country or network owner.
    const decisions = view(page).getByRole("table", { name: "Decisions in force" })
    const rows = decisions.locator("tbody tr")
    // The table replaces the engine's reading rows, which `loaded` does not
    // wait out; and a mark under a value wraps or not by its face's widths.
    await expect(rows).toHaveCount(8)
    await risen(page)
    await page.evaluate(() => document.fonts.ready)
    expect((await tableHeights(rows)).size).toBe(1)
    const tops = (await Promise.all((await rows.all()).map((row) => row.boundingBox()))).map(
      (box) => box!.y,
    )
    const steps = new Set(tops.slice(1).map((y, i) => Math.round(y - tops[i])))
    expect(steps.size).toBe(1)
    expect(
      (
        await tableHeights(
          view(page).getByRole("table", { name: "Alerts this server raised" }).locator("tbody tr"),
        )
      ).size,
    ).toBe(1)
    // The bouncers: one with a unit beside its kind, one without.
    expect(
      (await tableHeights(view(page).getByRole("table", { name: "Bouncers" }).locator("tbody tr")))
        .size,
    ).toBe(1)

    // The merged list: an address held twice and inside a broader block, and one held once.
    await choosePageView(page, "Overview")
    const blocked = view(page).locator("[data-slot=blocked-row]")
    await expect(blocked).toHaveCount(4)
    await risen(page)
    expect((await tableHeights(blocked)).size).toBe(1)

    await choosePageView(page, "Suricata")
    const alerts = view(page).getByRole("table", { name: "Alert events" })
    await expect(alerts.locator("tbody tr")).toHaveCount(20)
    await risen(page)
    expect((await tableHeights(alerts.locator("tbody tr"))).size).toBe(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
  })
}

test("a bouncer pulling into a flushed kernel table is not called protection", async ({ page }) => {
  await mockIntrusion(page, [], { overrides: { "/security/crowdsec/": crowdsecFlushed } })
  await page.goto("/security/intrusion?tab=crowdsec")
  const section = view(page)
  // One finding says it, with the restart of the bouncer that would put its set back.
  const finding = section.locator("[data-finding=enforcement]")
  await expect(finding).toContainText("The firewall bouncer is pulling and nothing is dropped")
  await expect(finding.getByRole("button", { name: "Restart" })).toBeVisible()
  await expect(
    section.locator("[data-slot=engine-head]").getByText("not dropping", { exact: true }),
  ).toBeVisible()
  await expect(section.getByText(/enforced by/)).toHaveCount(0)
  // The page's own state and the picture say it before the view is read.
  await expect(page.locator("[data-slot=intrusion-identity]")).toContainText(
    "CrowdSec not dropping",
  )
  await page.getByRole("tab", { name: "Overview" }).click()
  await expect(view(page).locator("[data-slot=engine-row][data-engine=crowdsec]")).toContainText(
    "not dropping",
  )
})

test("a CrowdSec ban sends exactly the value, the duration and the reason", async ({ page }) => {
  const mutations: Mutation[] = []
  await mockIntrusion(page, mutations)
  await page.goto("/security/intrusion?tab=crowdsec")

  await page.getByRole("button", { name: "Ban an address" }).click()
  const dialog = page.getByRole("dialog", { name: "Ban an address" })
  // Opened from CrowdSec's view, the form is CrowdSec's.
  await expect(dialog.getByRole("combobox", { name: "Banned by" })).toHaveText("CrowdSec")
  await expect(dialog.getByRole("button", { name: "Ban", exact: true })).toBeDisabled()
  await dialog.getByLabel("Address or range").fill("203.0.113.77")
  await dialog.getByRole("combobox", { name: "For how long" }).click()
  await page.getByRole("option", { name: "24 hours" }).click()
  await dialog.getByLabel("Reason").fill("scanning the admin panel")
  await dialog.getByRole("button", { name: "Ban", exact: true }).click()

  await expect
    .poll(() => mutations.find((m) => m.path === "/security/crowdsec/decisions"))
    .toEqual({
      method: "POST",
      path: "/security/crowdsec/decisions",
      body: { value: "203.0.113.77", duration: "24h", reason: "scanning the admin panel" },
    })
  await expect(dialog).toHaveCount(0)
})

test("the one ban form bans through a jail as well, with only the address", async ({ page }) => {
  const mutations: Mutation[] = []
  await mockIntrusion(page, mutations)
  await page.goto("/security/intrusion?tab=fail2ban")
  await loaded(page)

  await page.getByRole("button", { name: "Ban an address" }).click()
  const dialog = page.getByRole("dialog", { name: "Ban an address" })
  // Opened from fail2ban's view, it is the jail's: no length and no reason to give,
  // and the jail's own ban time in words.
  await expect(dialog.getByRole("combobox", { name: "Banned by" })).toHaveText("fail2ban · sshd")
  await expect(dialog.getByLabel("Reason")).toHaveCount(0)
  await expect(dialog).toContainText("Held for 2 h, the jail's ban time.")
  // A half-typed address is said, and the form will not send it.
  await dialog.getByLabel("Address or range").fill("192.0.2.2000")
  await expect(dialog.getByText("Not an address or a range.")).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Ban", exact: true })).toBeDisabled()
  // IPv6 and a range are taken by a jail as well.
  await dialog.getByLabel("Address or range").fill("2001:db8::/48")
  await expect(dialog.getByRole("button", { name: "Ban", exact: true })).toBeEnabled()
  await dialog.getByLabel("Address or range").fill("192.0.2.200")
  await dialog.getByRole("button", { name: "Ban", exact: true }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/fail2ban/sshd/ban")?.body)
    .toEqual({ ip: "192.0.2.200" })
  await expect(dialog).toHaveCount(0)
})

test("a ban that would lock the operator out is refused beside its field", async ({ page }) => {
  const mutations: Mutation[] = []
  await mockIntrusion(page, mutations, {
    refuse: {
      "POST /security/crowdsec/decisions": {
        status: 409,
        code: "would_lock_you_out",
        message:
          "198.51.100.0/24 covers your own address, 198.51.100.7, the address this session's tunnel arrives from.",
      },
    },
  })
  await page.goto("/security/intrusion?tab=crowdsec")
  await page.getByRole("button", { name: "Ban an address" }).click()
  const dialog = page.getByRole("dialog", { name: "Ban an address" })
  const field = dialog.getByLabel("Address or range")

  // The browser's own address is refused as it is typed, and nothing is sent.
  await field.fill("100.64.0.0/10")
  await expect(dialog.getByText(/This takes in your own address, 100\.110\.34\.9/)).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Ban", exact: true })).toBeDisabled()

  // An address only the server knows is the way in (a tunnel's) is refused by it.
  await field.fill("198.51.100.0/24")
  await dialog.getByRole("button", { name: "Ban", exact: true }).click()
  const refusal = dialog.getByRole("alert")
  await expect(refusal).toContainText("covers your own address")
  // The dialog stays open on the field it is about, with what was typed.
  await expect(field).toHaveValue("198.51.100.0/24")
  // The refusal was about the value sent: another value clears it.
  await field.fill("203.0.113.77")
  await expect(dialog.getByText("covers your own address")).toHaveCount(0)
  await expect(dialog.getByRole("button", { name: "Ban", exact: true })).toBeEnabled()
  expect(
    mutations.filter((m) => (m.body as { value?: string })?.value === "100.64.0.0/10"),
  ).toEqual([])
})

test("releasing a decision asks first, then deletes that decision", async ({ page }) => {
  const mutations: Mutation[] = []
  await mockIntrusion(page, mutations)
  await page.goto("/security/intrusion?tab=crowdsec")

  const row = view(page).locator("[data-decision='11']")
  const trigger = row.locator("[data-slot=explain]:visible")
  await trigger.press("Enter")
  const details = page.getByRole("dialog", { name: "CrowdSec decision #11 for 203.0.113.9" })
  await expect(details).toContainText("crowdsecurity/ssh-bf")
  await expect(details).toContainText("Until ")
  await expect(details.getByRole("button")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(details).toHaveCount(0)
  await row.getByRole("button", { name: "Release 203.0.113.9" }).click()
  const dialog = page.getByRole("dialog", { name: "Release 203.0.113.9" })
  await expect(dialog).toContainText("CrowdSec decision #11")
  await expect(dialog).toContainText("crowdsecurity/ssh-bf")
  expect(mutations.filter((m) => m.method === "DELETE")).toHaveLength(0)
  await dialog.getByRole("button", { name: "Release", exact: true }).click()

  await expect
    .poll(() => mutations.find((m) => m.method === "DELETE")?.path)
    .toBe("/security/crowdsec/decisions/11")
})

test("with no valid bouncer CrowdSec says nothing is enforcing its decisions", async ({ page }) => {
  await mockIntrusion(page, [], {
    overrides: {
      "/security/crowdsec/": {
        ...crowdsec,
        bouncers: [],
        enforcement: {
          ...crowdsec.enforcement,
          state: "unenforced",
          summary:
            "No bouncer is registered. Every decision is recorded and nothing drops the traffic it names.",
          bouncers: [],
          kernel: undefined,
          enforcedBy: [],
        },
      },
    },
  })
  await page.goto("/security/intrusion?tab=crowdsec")
  const section = view(page)
  const finding = section.locator("[data-finding=enforcement]")
  await expect(finding).toContainText("No bouncer enforces the decisions")
  // The fix is the firewall bouncer, installed from the finding.
  await expect(finding.getByRole("button", { name: "Install" })).toBeVisible()
  await expect(section.locator("[data-slot=engine-head]")).toContainText("not enforcing")
})

test.describe("enlarged intrusion readings", () => {
  test.use({ viewport: { width: 320, height: 770 }, hasTouch: true })

  test("the whole address is visible before opening a block or ban menu", async ({ page }) => {
    const range = "2001:db8:aaaa:bbbb:cccc:dddd:eeee:0000/112"
    await mockIntrusion(page, [], {
      overrides: {
        "/security/blocks": {
          ...blocks,
          entries: [...blocks.entries, { ...blocks.entries[2], value: range, range: true }],
        },
        "/fail2ban/sshd/bans": {
          ...sshdBans,
          bans: [...sshdBans.bans, { ...sshdBans.bans[0], ip: range }],
        },
      },
    })
    for (const [path, name] of [
      ["/security/intrusion", "Blocked addresses"],
      ["/security/intrusion/jails/sshd", "Banned addresses"],
    ]) {
      await page.goto(path)
      const table = page.getByRole("table", { name })
      const action = table.getByRole("button", { name: `Actions for ${range}` })
      await expect(action).toBeVisible()
      await risen(page)
      await page.evaluate(() => document.fonts.ready)
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 })
        for (const size of ["100%", "200%"]) {
          await page.evaluate((value) => (document.documentElement.style.fontSize = value), size)
          const addresses = table.locator("tbody td:first-child")
          for (const value of ["198.51.100.4", range]) {
            const address = addresses.getByText(value, { exact: true })
            await address.scrollIntoViewIfNeeded()
            await expectTextFits(address)
          }
          await action.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
          await expectPressBox(action)
        }
      }
    }
  })

  test("at 200% text the engine state, block sources and jail bans are readable", async ({
    page,
  }) => {
    await mockIntrusion(page, [])
    const open = async (path: string) => {
      await page.goto(path)
      await page.addStyleTag({ content: "html { font-size: 200% !important }" })
      await loaded(page)
      await page.evaluate(() => document.fonts.ready)
    }
    const readable = async (value: Locator) => {
      await expect(value).toBeVisible()
      expect(
        await value.evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1),
        String(value),
      ).toBe(true)
    }
    await open("/security/intrusion")
    const engine = view(page).locator("[data-slot=engine-row][data-engine=fail2ban]")
    await readable(engine.getByRole("button", { name: "fail2ban", exact: true }))
    await readable(engine.getByText("running", { exact: true }))
    const row = view(page).locator('[data-slot=blocked-row][data-value="203.0.113.9"]')
    await readable(row.getByText("203.0.113.9", { exact: true }))
    const held = row.getByRole("button", { name: /^the sshd jail, CrowdSec/ })
    await readable(held.getByText("the sshd jail, CrowdSec", { exact: true }))
    await held.tap()
    await expect(page.getByRole("dialog", { name: "Block sources for 203.0.113.9" })).toBeVisible()
    await open("/security/intrusion/jails/sshd")
    const ban = page
      .getByRole("table", { name: "Banned addresses" })
      .locator("[data-slot=ban-row]")
      .filter({ hasText: "203.0.113.9" })
    await readable(ban.getByText("203.0.113.9", { exact: true }))
    await readable(ban.getByText(/^banned /))
    await readable(page.locator("dd").filter({ hasText: "firewall" }))
  })
})

for (const touch of [false, true]) {
  test.describe(touch ? "block sources on a phone" : "block sources on a desktop", () => {
    test.use({ viewport: { width: touch ? 390 : 1440, height: 900 }, hasTouch: touch })

    test("each holder explains its own reason and expiry without opening an action", async ({
      page,
    }) => {
      const mutations: Mutation[] = []
      await mockIntrusion(page, mutations)
      // The fixture advances every expiry to the time of the request. Compare
      // each source with the timestamp the page actually received.
      const response = page.waitForResponse((r) =>
        new URL(r.url()).pathname.endsWith("/security/blocks"),
      )
      await page.goto("/security/intrusion")
      const served: typeof blocks = await (await response).json()
      const row = view(page).locator('[data-slot=blocked-row][data-value="203.0.113.9"]')
      const held = row.getByRole("button", { name: /^the sshd jail, CrowdSec/ })
      await expect(held).toBeVisible()
      await expect(held.getByText(touch ? "held 2 times" : "2 sources")).toBeVisible()
      await risen(page)
      const before = await rowHeights(row)
      if (touch) await held.tap()
      else await held.click()
      const details = page.getByRole("dialog", { name: "Block sources for 203.0.113.9" })
      const sources = details.getByRole("listitem")
      await expect(sources).toHaveCount(2)
      await expect(sources.first()).toContainText("fail2ban sshd")
      await expect(sources.first()).toContainText("repeated failures")
      await expect(sources.last()).toContainText("CrowdSec #11")
      await expect(sources.last()).toContainText("crowdsecurity/ssh-bf")
      const expiries = await sources
        .locator("time")
        .evaluateAll((times) => times.map((time) => time.getAttribute("datetime")))
      expect(expiries).toEqual(
        served.entries[0].sources.map((s) => ("until" in s ? s.until : undefined)),
      )
      await expect(details).toContainText("Also inside 203.0.113.0/24")
      await expect(details.getByRole("button")).toHaveCount(0)
      await expect(page.getByRole("menu")).toHaveCount(0)
      expect(await rowHeights(row)).toEqual(before)
      await page.keyboard.press("Escape")
      await expect(details).toHaveCount(0)
      for (const [value, expiry] of [
        ["192.0.2.77", "Expiry unknown"],
        ["203.0.113.0/24", "No expiry"],
      ]) {
        const single = view(page).locator(
          `[data-slot=blocked-row][data-value="${value}"] [data-slot=explain]`,
        )
        await single.press("Enter")
        const info = page.getByRole("dialog", { name: `Block sources for ${value}` })
        await expect(info).toContainText(expiry)
        await page.keyboard.press("Escape")
        await expect(info).toHaveCount(0)
      }
      expect(mutations).toEqual([])
    })
  })
}

test("every engine's refused addresses are folded into one list by address", async ({ page }) => {
  const mutations: Mutation[] = []
  await mockIntrusion(page, mutations)
  await page.goto("/security/intrusion")
  const table = view(page).getByRole("table", { name: "Blocked addresses" })
  const rows = table.locator("[data-slot=blocked-row]")
  const held = rows.filter({ hasText: "203.0.113.9" })
  await expect(held).toContainText("the sshd jail, CrowdSec")
  await expect(held).toContainText("crowdsecurity/ssh-bf")
  await expect(held).toContainText("inside 203.0.113.0/24")
  const range = table.locator('[data-slot=blocked-row][data-value="203.0.113.0/24"]')
  await expect(range).toContainText("for good")
  await expect(view(page)).toContainText(
    "4 community decisions that touch nothing else are not listed",
  )

  // Release from the jail that holds it, by the address it holds.
  await held.getByRole("button", { name: "Actions for 203.0.113.9" }).click()
  await page.getByRole("menuitem", { name: "Release from sshd" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/fail2ban/sshd/unban")?.body)
    .toEqual({ ip: "203.0.113.9" })
  // A CrowdSec release asks first, then deletes that decision.
  await held.getByRole("button", { name: "Actions for 203.0.113.9" }).click()
  await page.getByRole("menuitem", { name: "Release from CrowdSec" }).click()
  await page
    .getByRole("dialog", { name: "Release 203.0.113.9" })
    .getByRole("button", { name: "Release", exact: true })
    .click()
  // One toast for one release: the dialog adds no "completed" of its own.
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "203.0.113.9 released" }),
  ).toHaveCount(1)
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "completed" })).toHaveCount(0)
  await expect
    .poll(() => mutations.find((m) => m.method === "DELETE")?.path)
    .toBe("/security/crowdsec/decisions/11")
  // Block for good puts a deny rule in front of it; one the firewall holds is not offered.
  const once = rows.filter({ hasText: "198.51.100.4" })
  await once.getByRole("button", { name: "Actions for 198.51.100.4" }).click()
  await page.getByRole("menuitem", { name: "Block for good" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/firewall/rules")?.body)
    .toMatchObject({ action: "deny", from: "198.51.100.4" })
  await range.getByRole("button", { name: "Actions for 203.0.113.0/24" }).click()
  await expect(page.getByRole("menuitem", { name: "Block for good" })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Open firewall rule 1" })).toBeVisible()
})

test("a long merged list has search, a holder filter and says where it stops", async ({ page }) => {
  const many = Array.from({ length: 80 }, (_, i) => ({
    value: `198.51.100.${i + 1}`,
    range: false,
    engines: [i % 2 ? "fail2ban" : "crowdsec"],
    sources: [
      i % 2
        ? { engine: "fail2ban", ref: "sshd" }
        : { engine: "crowdsec", ref: String(100 + i), detail: "crowdsecurity/ssh-bf" },
    ],
  }))
  await mockIntrusion(page, [], {
    overrides: {
      "/security/blocks": {
        ...blocks,
        entries: many,
        distinct: 80,
        duplicated: 0,
        covered: 0,
        communityOnly: 0,
        truncated: true,
      },
    },
  })
  await page.goto("/security/intrusion")
  const rows = view(page).locator("[data-slot=blocked-row]")
  await expect(rows).toHaveCount(50)
  await expect(view(page)).toContainText("50 of 80 · the list stops at 500")
  await view(page).getByLabel("Search the blocked addresses").fill("198.51.100.7")
  await expect(rows).toHaveCount(11)
  await view(page).getByLabel("Search the blocked addresses").fill("")
  await view(page).getByRole("radio", { name: "fail2ban" }).click()
  await expect(rows).toHaveCount(40)
  for (const width of [844, 390, 320]) {
    await page.setViewportSize({ width, height: width === 844 ? 390 : 844 })
    await expect(view(page).getByRole("radio", { name: "fail2ban" })).toBeChecked()
    await expect(view(page).getByRole("radio", { name: "All", exact: true })).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(1)
  }
  await view(page).getByRole("radio", { name: "All", exact: true }).click()
  await view(page).getByRole("button", { name: "Show all" }).click()
  await expect(rows).toHaveCount(80)
})

test("the ban form says which engine already holds the address, for either engine", async ({
  page,
}) => {
  await mockIntrusion(page)
  await page.goto("/security/intrusion?tab=crowdsec")
  await page.getByRole("button", { name: "Ban an address" }).click()
  const dialog = page.getByRole("dialog", { name: "Ban an address" })
  await dialog.getByLabel("Address or range").fill("203.0.113.9")
  await expect(dialog.getByText(/already held by fail2ban sshd, CrowdSec #11/)).toBeVisible()
  await dialog.getByLabel("Address or range").fill("203.0.113.200")
  await expect(
    dialog.getByText("203.0.113.200 is inside 203.0.113.0/24 (the firewall)."),
  ).toBeVisible()
  await dialog.getByLabel("Address or range").fill("198.51.100.99")
  await expect(dialog.getByText(/already held|is inside/)).toHaveCount(0)

  // The same form with a jail chosen keeps what was typed and says the same.
  await dialog.getByRole("combobox", { name: "Banned by" }).click()
  await page.getByRole("option", { name: "fail2ban · sshd" }).click()
  await dialog.getByLabel("Address or range").fill("198.51.100.4")
  await expect(dialog.getByText(/already held by fail2ban sshd, CrowdSec #12/)).toBeVisible()
})

test("Tune retries the named jail before showing editable values and validates changes only", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  const config = "/fail2ban/sshd/config"
  const overrides: Record<string, unknown> = {
    [config]: {
      name: "sshd",
      maxRetry: 0,
      banTime: 0,
      findTime: 0,
      ignoreIp: [],
      error: "No answer from sshd.",
    },
  }
  await mockIntrusion(page, mutations, { overrides })
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto("/security/intrusion/jails/sshd")
  await page.getByRole("button", { name: "More actions for sshd" }).click()
  await page.getByRole("menuitem", { name: "Tune" }).click()
  const dialog = page.getByRole("dialog", { name: "Tune sshd" })
  await expect(dialog).toContainText("No answer from sshd.")
  const apply = dialog.getByRole("button", { name: "Apply" })
  await expect(apply).toBeDisabled()
  await expect(dialog.getByRole("textbox")).toHaveCount(0)
  overrides[config] = { name: "sshd", maxRetry: 6, banTime: -1, findTime: 900, ignoreIp: ["::1"] }
  await dialog.getByRole("button", { name: "Try again" }).click()
  const window = dialog.getByRole("textbox", { name: "Window" })
  await expect(window).toHaveValue("900")
  await expect(dialog.getByRole("textbox", { name: "Ban for" })).toHaveValue("-1")
  await expect(dialog.getByRole("button", { name: "Stop allowlisting ::1" })).toBeVisible()
  await window.fill("29")
  await expect(dialog).toContainText("Enter a whole number from 30 to 604800.")
  await expect(apply).toBeDisabled()
  await window.fill("900")
  await expect(apply).toBeDisabled()
  await window.fill("1200")
  await apply.click()
  await expect
    .poll(() => mutations.filter((m) => m.path === config).map((m) => m.body))
    .toEqual([{ params: { findtime: 1200 } }])
})

test("a jail is a page of its own: its line, what it holds and its policy", async ({ page }) => {
  // Every verb on the page, end to end: longer than one check under load.
  test.slow()
  const mutations: Mutation[] = []
  await mockIntrusion(page, mutations, {
    overrides: {
      "/fail2ban/sshd/config": {
        maxRetry: 5,
        findTime: 600,
        banTime: 7200,
        ignoreIp: ["127.0.0.0/8"],
      },
    },
  })
  await page.goto("/security/intrusion?tab=fail2ban")
  await loaded(page)

  // The jails are a table read down its columns; the name goes to the jail's page.
  const jailsTable = view(page).getByRole("table", { name: "Jails" })
  const row = jailsTable.locator("[data-slot=jail-row]").filter({ hasText: "sshd" })
  await expect(row).toContainText("/var/log/auth.log")
  await expect(row).toContainText("5 in 10 min, 2 h ban")
  await row.getByRole("link", { name: "sshd" }).click()
  await expect(page).toHaveURL(/\/security\/intrusion\/jails\/sshd$/)
  await expect(page.getByRole("dialog")).toHaveCount(0)

  // No rail and no walk: the list is one press back.
  await expect(page.getByRole("navigation", { name: "Jails" })).toHaveCount(0)
  await expect(page.locator("[data-slot=reading-line]")).toHaveCount(0)

  const line = page.locator("[data-slot=jail-identity]")
  await expect(line).toContainText("sshd")
  await expect(line).toContainText("2 banned now")
  await expect(line).toContainText("/var/log/auth.log")
  await expect(line).toContainText("3 failing now")

  // The policy's findings lead the page, each a sentence.
  await expect(page.getByText("Its bans do not stop the traffic")).toBeVisible()
  await expect(page.getByText("sshd listens on 2222, and the ban drops only ssh")).toBeVisible()
  await expect(page.getByText("a restart loads 3")).toBeVisible()
  await expect(page.getByText("5 failures within 10 minutes earn a 2-hour ban")).toBeVisible()
  await expect(page.getByText("journal _SYSTEMD_UNIT=ssh.service + _COMM=sshd")).toBeVisible()
  await expect(page.getByText("2222 not covered")).toBeVisible()
  await expect(page.getByText("blocks nothing", { exact: true })).toBeVisible()

  // Who it holds, with when each ban began and ends and how often the record saw it.
  const banned = page
    .getByRole("table", { name: "Banned addresses" })
    .locator("[data-slot=ban-row]")
  await expect(banned).toHaveCount(2)
  await expect(banned.filter({ hasText: "203.0.113.9" })).toContainText("11×")
  await expect(banned.filter({ hasText: "203.0.113.9" })).toContainText("from now")
  await page.getByRole("button", { name: "Actions for 203.0.113.9" }).click()
  await page.getByRole("menuitem", { name: "Release" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/fail2ban/sshd/unban")?.body)
    .toEqual({ ip: "203.0.113.9" })
  await page.getByRole("button", { name: "Actions for 198.51.100.4" }).click()
  await page.getByRole("menuitem", { name: "Never ban" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/fail2ban/sshd/ignore")?.body)
    .toEqual({ ip: "198.51.100.4", add: true })

  // The rest of its verbs are behind the line's menu.
  // Release all asks first, naming how many go, and sends nothing until it is answered.
  await page.getByRole("button", { name: "More actions for sshd" }).click()
  await page.getByRole("menuitem", { name: "Release all" }).click()
  const asked = page.getByRole("dialog", { name: "Release all in sshd" })
  await expect(asked).toContainText("2 addresses may connect again")
  expect(mutations.some((m) => m.path === "/fail2ban/sshd/unban-all")).toBe(false)
  await asked.getByRole("button", { name: "Release all" }).click()
  await expect.poll(() => mutations.some((m) => m.path === "/fail2ban/sshd/unban-all")).toBe(true)
  await expect(asked).toHaveCount(0)
  await page.getByRole("button", { name: "More actions for sshd" }).click()
  await page.getByRole("menuitem", { name: "Tune" }).click()
  const tuning = page.getByRole("dialog", { name: "Tune sshd" })
  await expect(tuning.getByRole("textbox", { name: "Failures" })).toHaveValue("5")
  await tuning.getByRole("button", { name: "Cancel" }).click()

  // Its log is a view of its own.
  await choosePageView(page, "Log")
  await expect(page).toHaveURL(/\/jails\/sshd\?tab=log$/)

  // The way back opens the engine the jail belongs to.
  await page.locator("[data-slot=page-context]").getByRole("link", { name: "Intrusion" }).click()
  await expect(page).toHaveURL(/\/security\/intrusion\?tab=fail2ban$/)
})

test("a jail's findings and actions are readable wide or narrow", async ({ page }) => {
  // Its label column is the Policy list's: a name longer than it wraps
  // rather than losing the part that tells actions apart.
  await mockIntrusion(page, [])
  for (const width of [2000, 820, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto("/security/intrusion/jails/sshd")
    await loaded(page)
    const findings = view(page).locator("[data-finding]")
    await expect(findings.first()).toContainText("Its bans do not stop the traffic")
    const drift = findings.nth(1).getByRole("button", { name: "5 attempts now, 3 after restart" })
    await expect(drift).toBeVisible()
    expect(
      await drift
        .getByText("5 attempts now, 3 after restart")
        .evaluate((title) => title.scrollWidth <= title.clientWidth + 1),
      `${width}`,
    ).toBe(true)
    await drift.click()
    const title = "5 attempts now, 3 after restart"
    const detail = page.getByRole("dialog", { name: width === 390 ? "Finding details" : title })
    if (width === 390) {
      await expectPhoneScreen(detail, "task", width, 1000)
      await expect(detail).toContainText(title)
    }
    await expect(detail).toContainText(sshdPolicy.findings[0].text)
    await page.keyboard.press("Escape")
    await expect(detail).toHaveCount(0)
    await expect(drift).toBeFocused()
    const name = page.locator("dt").filter({ hasText: /^iptables-multiport$/ })
    await expect(name).toBeVisible()
    const cut = await name
      .locator("span")
      .evaluate((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight + 1)
    expect(cut, `${width}`).toBe(false)
  }
})

test("a Release all that fails part way reads the jail again", async ({ page }) => {
  // Released in batches: one that failed after others went through still
  // released those, so the list is read again rather than left as it was.
  await mockIntrusion(page, [], {
    refuse: {
      "POST /fail2ban/sshd/unban-all": {
        status: 502,
        code: "refused",
        message: "fail2ban-client: the second batch failed",
      },
    },
  })
  let reads = 0
  page.on("request", (request) => {
    if (
      request.method() === "GET" &&
      new URL(request.url()).pathname === "/api/v1/fail2ban/sshd/bans"
    )
      reads++
  })
  await page.goto("/security/intrusion/jails/sshd")
  const banned = page
    .getByRole("table", { name: "Banned addresses" })
    .locator("[data-slot=ban-row]")
  await expect(banned).toHaveCount(2)
  const before = reads
  await page.getByRole("button", { name: "More actions for sshd" }).click()
  await page.getByRole("menuitem", { name: "Release all" }).click()
  await page
    .getByRole("dialog", { name: "Release all in sshd" })
    .getByRole("button", { name: "Release all" })
    .click()
  // Well inside the page's 20-second poll, so only the refresh can pass it.
  await expect.poll(() => reads, { timeout: 2_000 }).toBeGreaterThan(before)
})

test("a jail that reads nothing says so first, and a name fail2ban lacks is said", async ({
  page,
}) => {
  const blind = {
    ...jails,
    jails: [
      {
        ...jails.jails[0],
        name: "nginx-http-auth",
        currentlyBanned: 0,
        bannedIps: [],
        fileList: ["/var/log/nginx/error.log"],
        missing: ["/var/log/nginx/error.log"],
      },
    ],
  }
  await mockIntrusion(page, [], {
    overrides: {
      "/fail2ban/": blind,
      "/fail2ban/nginx-http-auth/policy": { ...sshdPolicy, name: "nginx-http-auth", findings: [] },
      "/fail2ban/nginx-http-auth/bans": { jail: "nginx-http-auth", bans: [] },
    },
  })
  await page.goto("/security/intrusion/jails/nginx-http-auth")
  await expect(page.locator("[data-slot=jail-identity]")).toContainText("reads nothing")
  await expect(page.getByText("It reads nothing")).toBeVisible()
  await expect(page.getByText("/var/log/nginx/error.log is not on this host")).toBeVisible()
  await expect(page.getByText("Nobody is banned right now.")).toBeVisible()

  // A jail fail2ban would not report on is not watching, whatever its zeros say.
  await mockIntrusion(page, [], {
    overrides: {
      "/fail2ban/": {
        ...jails,
        jails: [
          {
            ...jails.jails[0],
            currentlyBanned: 0,
            bannedIps: [],
            error: "Sorry but the jail 'sshd' does not exist",
          },
        ],
      },
    },
  })
  await page.goto("/security/intrusion/jails/sshd")
  await expect(page.locator("[data-slot=jail-identity]")).toContainText("not answering")
  await expect(page.locator("[data-slot=jail-identity]")).not.toContainText("watching")
  await expect(page.getByText("fail2ban would not report on it")).toBeVisible()

  await page.goto("/security/intrusion/jails/postfix")
  await expect(page.getByText("fail2ban has no jail named postfix")).toBeVisible()
  await expect(page.getByRole("link", { name: "Intrusion" }).last()).toBeVisible()
})

test("a jail's page says nothing about its bans until fail2ban has answered", async ({ page }) => {
  await mockIntrusion(page)
  // fail2ban's status never lands: the bans are not asked for, and nobody is said to be free.
  await page.route("**/api/v1/fail2ban/", () => new Promise(() => {}))
  await page.goto("/security/intrusion/jails/sshd")
  // The Overview waits as one block until what needs attention is known.
  await expect(view(page).getByRole("status")).toContainText("Reading sshd")
  // Fixed wait for a non-event: nobody is said to be free while the status is unread.
  await page.waitForTimeout(800)
  await expect(page.getByText("Nobody is banned right now.")).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Banned now" })).toHaveCount(0)
})

test("a ban across the access boundary is shown first and sent acknowledged", async ({ page }) => {
  const mutations: Mutation[] = []
  const impacts = [
    {
      boundary: "allowlist",
      level: "affects",
      text: "100.64.0.12 overlaps 100.64.0.0/10, which the allowlist admits: a ban refuses the dashboard's port to anyone else arriving from it.",
    },
  ]
  await mockIntrusion(page, mutations, { overrides: { "/security/boundary/check": { impacts } } })
  await page.goto("/security/intrusion?tab=crowdsec")
  await page.getByRole("button", { name: "Ban an address" }).click()
  const dialog = page.getByRole("dialog", { name: "Ban an address" })
  await dialog.getByLabel("Address or range").fill("100.64.0.12")
  await expect(dialog.getByText("This crosses the dashboard's access boundary")).toBeVisible()
  await expect(dialog.getByText(/which the allowlist admits/)).toBeVisible()
  await dialog.getByRole("button", { name: "Ban", exact: true }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/security/crowdsec/decisions")?.body)
    .toEqual({ value: "100.64.0.12", duration: "4h", acknowledgeBoundary: true })
})

test("a ban that would cut this session cannot be sent, from a jail's page either", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockIntrusion(page, mutations, {
    overrides: {
      "/security/boundary/check": {
        impacts: [
          {
            boundary: "allowlist",
            level: "cuts",
            text: "100.110.34.0/24 covers 100.110.34.9, the address this session arrives from: a ban would end it.",
          },
        ],
      },
    },
  })
  await page.goto("/security/intrusion/jails/sshd")
  await page.getByRole("button", { name: "Ban an address" }).click()
  const dialog = page.getByRole("dialog", { name: "Ban an address" })
  // On a jail's page the form is that jail's, with no engine to pick.
  await expect(dialog.getByRole("combobox", { name: "Banned by" })).toHaveCount(0)
  await dialog.getByLabel("Address or range").fill("100.110.34.0/24")
  // Said beside the field as it is typed, before the server is asked.
  await expect(dialog.getByText(/This takes in your own address, 100\.110\.34\.9/)).toBeVisible()
  await expect(dialog.getByText("This would cut your way in")).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Ban", exact: true })).toBeDisabled()
  expect(mutations).toHaveLength(0)
})

test("a stopped fail2ban is a state with Start, and its client's error is under a fold", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  const said = "Failed to access socket path: /var/run/fail2ban/fail2ban.sock. Is fail2ban running?"
  await mockIntrusion(page, mutations, {
    overrides: {
      "/fail2ban/": {
        available: true,
        running: false,
        jails: [],
        error: said,
        fault: { unit: "inactive", reason: "socket", said },
      },
    },
  })
  await page.goto("/security/intrusion")
  // The Overview says it first, with Start.
  await expect(view(page)).toContainText("fail2ban is stopped")
  await expect(page.locator("[data-slot=intrusion-identity]")).toContainText("fail2ban not running")
  await view(page).getByRole("button", { name: "Start" }).click()
  await expect
    .poll(() => mutations.some((m) => m.path === "/systemd/fail2ban.service/start"))
    .toBe(true)

  await page.getByRole("tab", { name: "fail2ban" }).click()
  const section = view(page)
  await expect(section.locator("[data-slot=engine-head]")).toContainText("not running")
  const state = section.locator("[data-slot=missing-thing]")
  await expect(state).toContainText("fail2ban is stopped")
  // The daemon's own words are evidence, never the headline.
  await expect(state.getByText(said)).toBeHidden()
  await state.getByText("What the server said").click()
  await expect(state.getByText(said)).toBeVisible()
  await expect(state.getByRole("link", { name: "Service" })).toHaveAttribute(
    "href",
    "/processes/services/fail2ban.service",
  )
  // CrowdSec still takes a ban.
  await expect(page.getByRole("button", { name: "Ban an address" })).toBeEnabled()
})

test("fail2ban that will not start on a missing log is offered the journal, not Start", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockIntrusion(page, mutations, { overrides: { "/fail2ban/": fail2banMissingLog } })
  await page.goto("/security/intrusion?tab=fail2ban")
  const state = view(page).locator("[data-slot=missing-thing]")
  await expect(state).toContainText("fail2ban will not start: the sshd jail's log is missing")
  await expect(state.getByRole("button", { name: "Start" })).toHaveCount(0)
  await state.getByRole("button", { name: "Read the journal" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/fail2ban/sshd/journal")?.method)
    .toBe("POST")
})

test("a fail2ban that runs and does not answer is not offered Start", async ({ page }) => {
  await mockIntrusion(page, [], {
    overrides: {
      "/fail2ban/": {
        available: true,
        running: false,
        jails: [],
        error: "timed out",
        fault: { unit: "active", said: "timed out" },
      },
    },
  })
  await page.goto("/security/intrusion?tab=fail2ban")
  const state = view(page).locator("[data-slot=missing-thing]")
  await expect(state).toContainText("fail2ban is running and not answering")
  await expect(page.locator("[data-slot=intrusion-identity]")).toContainText(
    "fail2ban not answering",
  )
  // Its unit is up: the engine is not answering, which is not "not running".
  await expect(view(page).locator("[data-slot=engine-head]")).toContainText("not answering")
  await expect(view(page).locator("[data-slot=engine-head]")).not.toContainText("not running")
  await expect(state.getByRole("button", { name: "Start" })).toHaveCount(0)
  await expect(state.getByRole("button", { name: "Log" })).toBeVisible()
})

test("an engine whose read fails says so in its own view, and the page still opens", async ({
  page,
}) => {
  await mockIntrusion(page)
  await page.route("**/api/v1/security/crowdsec/", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "internal", message: "cscli did not answer" } }),
    }),
  )
  await page.goto("/security/intrusion")
  await expect(page.locator("[data-slot=intrusion-identity]")).toContainText("CrowdSec not read")
  await expect(view(page).locator("[data-slot=engine-row][data-engine=crowdsec]")).toContainText(
    "not read",
  )
  await expect(view(page).locator("[data-slot=engine-row][data-engine=fail2ban]")).toContainText(
    "1 jail",
  )
  await page.getByRole("tab", { name: "CrowdSec" }).click()
  await expect(view(page).getByText("Cscli did not answer")).toBeVisible()
  await expect(view(page).getByRole("button", { name: "Try again" })).toBeVisible()
})

test("Suricata's setup moves the capture, fetches rules and reads the queue it depends on", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockIntrusion(page, mutations, {
    overrides: { "/security/suricata/": { ...suricataEngine, active: false } },
  })
  await page.goto("/security/intrusion?tab=suricata")
  const section = view(page)
  const setup = section.getByRole("table", { name: "Suricata's set-up" })
  await expect(setup.locator("[data-setting=seeing]")).toContainText("1,824,113 packets")
  await expect(setup.locator("[data-setting=rules]")).toContainText("47,213 rules")
  await expect(setup.locator("[data-setting=rules]")).toContainText("et/open")

  await setup.getByRole("combobox", { name: "Interface to capture on" }).click()
  await page.getByRole("option", { name: /^ens4/ }).click()
  await setup.getByRole("button", { name: "Move" }).click()
  const dialog = page.getByRole("dialog", { name: "Capture on ens4" })
  await expect(dialog).toContainText("suricata -T")
  expect(mutations).toHaveLength(0)
  await dialog.getByRole("button", { name: "Move", exact: true }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/security/suricata/interface")?.body)
    .toEqual({ interface: "ens4" })

  await setup.getByRole("button", { name: "Update" }).click()
  await expect
    .poll(() => mutations.some((m) => m.path === "/security/suricata/rules/update"))
    .toBe(true)
  await setup.getByRole("button", { name: "Start" }).click()
  await expect.poll(() => mutations.some((m) => m.path === "/security/suricata/start")).toBe(true)

  // The queue rules are read and never written: which chain, and that it drops when Suricata stops.
  const queue = section.getByRole("table", { name: "Queue rules" })
  await expect(queue.locator("tbody tr")).toContainText("FORWARD")
  await expect(queue.locator("tbody tr")).toContainText("drops")
  await expect(section.locator("[data-slot=suricata-queue]")).toContainText(
    "A queue rule without bypass drops what it queues",
  )
  // A stopped Suricata is the page's state and its node's word.
  await expect(page.locator("[data-slot=intrusion-identity]")).toContainText("Suricata not running")
})

test("Suricata reads its mode, its severities, its signatures and its latest alerts", async ({
  page,
}) => {
  await mockIntrusion(page)
  await page.goto("/security/intrusion?tab=suricata")
  const section = view(page)

  const head = section.locator("[data-slot=engine-head]")
  await expect(head.locator("[data-fact=mode]")).toHaveText("IDS, watching")
  await expect(head.locator("[data-fact=rules]")).toHaveText("47,213 rules")
  await expect(section.getByRole("table", { name: "Suricata's set-up" })).toContainText(
    "/etc/default/suricata",
  )

  // No tiles and no severity band: the severities are filters with their counts.
  await expect(section.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(section.locator("[data-slot=bar-reading]")).toHaveCount(0)
  await expect(section.locator("[data-slot=bar-list]")).toHaveCount(0)
  const severity = section.getByRole("group", { name: "Severity" })
  await expect(severity.getByRole("button", { name: /^High/ })).toContainText("1")

  // What fired, most first, as rows read down columns, every one one height.
  const signatures = section
    .getByRole("table", { name: "Signatures that fired" })
    .locator("tbody tr")
  await expect(signatures).toHaveCount(6)
  await expect(signatures.first()).toContainText("ET SCAN Suspicious inbound to MSSQL port 1433")
  await risen(page)
  expect((await tableHeights(signatures)).size).toBe(1)

  const alerts = section.getByRole("table", { name: "Alert events" }).locator("tbody tr")
  await expect(alerts).toHaveCount(20)
  const first = alerts.first()
  await expect(first).toContainText("203.0.113.141")
  await expect(first).toContainText(":443")
  await expect(first).toContainText("ET EXPLOIT Apache Log4j RCE Attempt")
})

test("an IPS Suricata says it can drop, and a blocked alert says it was", async ({ page }) => {
  await mockIntrusion(page, [], {
    overrides: {
      "/security/suricata/": {
        ...suricata,
        mode: "ips",
        modeSource: "suricata.yaml (nfq)",
        alerts: suricata.alerts.map((a, i) => (i === 0 ? { ...a, action: "blocked" } : a)),
      },
    },
  })
  await page.goto("/security/intrusion?tab=suricata")
  const section = view(page)
  await expect(section.locator("[data-slot=engine-head] [data-fact=mode]")).toContainText(
    "IPS, dropping",
  )
  await expect(
    section.getByRole("table", { name: "Alert events" }).locator("tbody tr").first(),
  ).toContainText("dropped")
  await page.getByRole("tab", { name: "Overview" }).click()
  await expect(view(page).locator("[data-slot=engine-row][data-engine=suricata]")).toContainText(
    "can drop",
  )
})

test("a Suricata log it may not read names the path and why", async ({ page }) => {
  await mockIntrusion(page, [], {
    overrides: {
      "/security/suricata/": {
        ...suricata,
        alerts: [],
        scanned: 0,
        bySeverity: [],
        topSignatures: [],
        logRefused: "it is outside the log roots this dashboard may read",
      },
    },
  })
  await page.goto("/security/intrusion?tab=suricata")
  const section = view(page)
  const finding = section.locator("[data-finding=eve-refused]")
  await expect(finding).toContainText(
    "/var/log/suricata/eve.json is outside the logs this dashboard may read",
  )
  await expect(section.getByRole("table", { name: "Signatures that fired" })).toHaveCount(0)
})

test("engines that are not installed hand off to their packages, fail2ban included", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockIntrusion(page, mutations, { overrides: NONE })
  await page.goto("/security/intrusion")

  // With nothing installed the page says so, as its one finding, and has no ban to offer.
  await expect(page.locator("[data-slot=intrusion-identity]")).toContainText("No engine installed")
  await expect(page.getByRole("button", { name: "Ban an address" })).toHaveCount(0)
  await expect(page.getByRole("tab")).toHaveCount(1)
  await expect(page.getByRole("tab", { name: /^Overview/ })).toBeVisible()
  await expect(view(page)).toContainText("No intrusion prevention is installed")
  await expect(view(page)).toContainText("Nothing is blocked right now.")
  // The finding's button, which fail2ban's own card names the same way.
  await expect(view(page).getByRole("button", { name: "Install fail2ban" })).toHaveCount(2)
  await view(page)
    .locator("[data-slot=finding-list]")
    .getByRole("button", { name: "Install fail2ban" })
    .click()
  await expect(page.getByRole("tab", { name: "fail2ban" })).toHaveAttribute("aria-selected", "true")
  await expect(view(page).getByText("fail2ban is not installed")).toBeVisible()
  await view(page).getByRole("button", { name: "Install fail2ban" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/packages/install")?.body)
    .toEqual({ packages: ["fail2ban"] })

  await page.goto("/security/intrusion")
  await view(page)
    .locator("[data-slot=engine-row][data-engine=crowdsec]")
    .getByRole("button", { name: "Install" })
    .click()
  await expect(view(page).getByText("CrowdSec is not installed")).toBeVisible()
  await expect(view(page).getByRole("button", { name: "Install crowdsec" })).toBeVisible()
  await page.goto("/security/intrusion?tab=suricata")
  await expect(view(page).getByText("Suricata is not installed")).toBeVisible()
  await expect(view(page)).toContainText("signatures")
  await expect(view(page).getByRole("button", { name: "Install suricata" })).toBeVisible()
})

test("on the RHEL family fail2ban's install is EPEL first, with the line to type", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockIntrusion(page, mutations, { overrides: { ...NONE, "/fail2ban/": fail2banOnRocky } })
  await page.goto("/security/intrusion?tab=fail2ban")
  await expect(view(page).getByText("fail2ban needs EPEL on this host")).toBeVisible()
  await expect(view(page)).toContainText("dnf install -y epel-release && dnf install -y fail2ban")
  await view(page).getByRole("button", { name: "Install epel-release" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/packages/install")?.body)
    .toEqual({ packages: ["epel-release"] })
})

test("a reader without the admin capability cannot ban, release or read Suricata", async ({
  page,
}) => {
  await mockIntrusion(page, [], { session: viewer })
  await page.goto("/security/intrusion")
  await loaded(page)
  // Three engines are still read about; Suricata is not asked after, and the
  // page does not wait on it.
  await expect(page.locator("[data-slot=intrusion-identity]")).toContainText("2 engines watching")
  await expect(view(page).locator("[data-slot=engine-row][data-engine=suricata]")).toContainText(
    "administrators only",
  )
  await expect(page.getByRole("tab", { name: "Suricata" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Ban an address" })).toHaveCount(0)
  // The merged list offers a reader the lookups and nothing that changes a hold.
  await view(page).getByRole("button", { name: "Actions for 203.0.113.9" }).click()
  await expect(page.getByRole("menuitem", { name: /^Release/ })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Block for good" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  // The jails still open, with nothing to press on them.
  await page.getByRole("tab", { name: "fail2ban" }).click()
  await expect(view(page).getByRole("button", { name: /^Actions for sshd/ })).toHaveCount(0)

  await page.getByRole("tab", { name: "CrowdSec" }).click()
  await expect(
    view(page).getByRole("table", { name: "Decisions in force" }).locator("tbody tr").first(),
  ).toBeVisible()
  await expect(page.getByRole("button", { name: /^Release 203/ })).toHaveCount(0)
  await page.goto("/security/intrusion?tab=suricata")
  await expect(page.getByText("Suricata's alerts need an administrator")).toBeVisible()

  await page.goto("/security/intrusion/jails/sshd")
  await expect(page.locator("[data-slot=jail-identity]")).toContainText("2 banned now")
  await expect(page.getByRole("button", { name: "Ban an address" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Unban / })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Never ban / })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Actions for / })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "More actions for sshd" })).toHaveCount(0)
})

test("an administrator who may not destroy is not offered a release", async ({ page }) => {
  await mockIntrusion(page, [], {
    session: { ...viewer, capabilities: ["read", "service.control", "system.admin"] },
  })
  await page.goto("/security/intrusion?tab=crowdsec")
  await expect(
    view(page).getByRole("table", { name: "Decisions in force" }).locator("tbody tr").first(),
  ).toBeVisible()
  await expect(page.getByRole("button", { name: "Ban an address" })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Release 203/ })).toHaveCount(0)
})
