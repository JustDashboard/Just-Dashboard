import { expect, test, type Locator, type Page, type Route } from "@playwright/test"
import { DATABASE_SURFACES, mockDatabases } from "./database-fixture"
import { answerSystemUsers, mockSystemUsers } from "./system-users-fixture"
import { mockProject } from "./deploy-fixture"
import { mockStackProject, mockStackSources, stackState } from "./deploy-stack-fixture"
import { risen, stillFrame } from "./risen"
import { SHIFT_BUDGET, watchShifts } from "./layout-shift"
import { mockWorkbench } from "./workbench-fixture"
import { mockOverview as mockProxyOverview, mockProxy, mockShowcase } from "./proxy-fixtures"
import { mockIntrusion } from "./security-intrusion-fixture"
import { mockLogins } from "./security-logins-fixture"
import { mockNetwork } from "./network-fixture"
import { mockPM2 } from "./pm2-fixture"
import { mockVolumes } from "./docker-volumes-fixture"
import { INCUS_ID, mockVMs } from "./vms-fixture"
import { mockJobs } from "./docker-volume-page-fixture"
import { FILE_VOLUMES, mockVolumeFiles } from "./docker-volume-files-fixture"
import { IMAGES, mockImages } from "./docker-images-fixture"
import { mockNetworkPage } from "./docker-network-page-fixture"
import { mockHost as mockPackages } from "./packages-fixture"
import { mockDNSServicePage } from "./network-dns-services-fixture"
import { mockContainerPage, N8N } from "./container-page-fixture"
import { mockContainerStorage } from "./container-storage-fixture"
import { mockStackDetail } from "./stack-detail-fixture"
import { mockGitHubRepo } from "./github-repo-fixture"
import { mockStacks } from "./stacks-fixture"
import { DOCKER_CONTAINERS, dockerStats, mockDockerHost } from "./docker-fixture"
import { mockSections } from "./deploy-section-fixture"
import { mockGitHubPage } from "./github-fixture"
import { boxesAlongTheWindow } from "./window-frame"
import { busyMap, mockServerMap } from "./server-map-fixture"
import { mockFleet } from "./database-fleet-fixture"
import { mockContextFiles } from "./files-context-fixture"
import { mockPanel } from "./git-panel-fixture"
import { mockLensLogs, PG } from "./logs-lens-fixture"
import {
  mockRemoteDesktop,
  OFFICE,
  overview as remoteDesktopOverview,
} from "./remote-desktop-fixture"
import { colouredPills } from "./coloured-pills"
import { expectReadable, inkContrast } from "./ink-contrast"
import { expectGlassBudget, liveGlass } from "./live-glass"

/**
 * The design system's rules, checked in a browser rather than in a document.
 *
 * Each assertion here corresponds to a defect the September unification pass
 * shipped and a manual audit later found. None of them could have been caught by
 * `tsc` or by a unit test, because in every case the markup was valid and the
 * component rendered — it just rendered something a person could not reach:
 *
 *   five row-action clusters were revealed only by `group-hover`, so on a touch
 *   screen the delete and rename buttons for a Redis key, a query result row and
 *   a table column did not exist;
 *
 *   eleven icon-only buttons carried a native `title` and no accessible name,
 *   so a screen reader announced "button" and nothing else;
 *
 *   an activatable table row drew the same wash for hover, for keyboard focus
 *   and for selection, so a keyboard user could not tell where they were.
 *
 * The checks are deliberately structural — "every X on this page satisfies Y" —
 * rather than pinned to the specific components that were wrong. A rule that
 * only knows about the instances already fixed catches nothing new.
 */

const now = new Date().toISOString()

const user = {
  authenticated: true,
  needsTotp: false,
  needsEnrollment: false,
  require2fa: false,
  capabilities: [
    "read",
    "service.control",
    "file.write",
    "terminal",
    "destructive",
    "system.admin",
  ],
  user: {
    id: 1,
    username: "operator",
    role: "admin",
    totpEnabled: true,
    disabled: false,
    mustChangePassword: false,
    lastLoginAt: now,
    createdAt: now,
  },
}

async function json(route: Route, body: unknown) {
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
}

/**
 * Just enough of the API to get a signed-in shell with some rows in it. Anything
 * not named answers with an empty list, because a page that renders an empty
 * state is still a page whose controls have to be reachable and labelled.
 *
 * The deployment fleet is the one read that cannot be a list: it is an object,
 * and an empty list in its place is a page that throws rather than one that is
 * empty. The GitHub App's status on Credentials is the other.
 */
async function mockShell(page: Page) {
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    if (path === "/auth/session") return json(route, user)
    if (path === "/dashboard/features")
      return json(route, {
        profile: "essentials",
        index: false,
        indexAvailable: true,
        installProfile: "essentials",
        canManage: true,
      })
    if (path === "/updates/self") return json(route, { current: "0.6.7", latest: "0.6.7" })
    if (await answerSystemUsers(route)) return
    if (path === "/deploy/" && url.searchParams.get("view") === "fleet") {
      return json(route, {
        deployments: [],
        activeWork: [],
        slots: { heavyUsed: 0, heavyCapacity: 2, lightUsed: 0, lightCapacity: 4 },
      })
    }
    if (path === "/deploy/github-app/") return json(route, { configured: false, installations: [] })
    if (path === "/remote-desktop/") return json(route, remoteDesktopOverview())
    if (path === "/map/") return json(route, busyMap)
    if (path === "/map/layout") return json(route, { layout: null })
    if (path === "/security/boundary")
      return json(route, { checks: [], allowlist: [], sshPorts: [] })
    if (path.startsWith("/audit")) {
      return json(route, {
        entries: [
          {
            id: 1,
            at: now,
            actor: "operator",
            action: "container.restart",
            target: "web",
            status: 200,
            method: "POST",
            path: "/docker/containers/web/restart",
            ip: "127.0.0.1",
          },
        ],
        total: 1,
      })
    }
    return json(route, [])
  })
}

const SURFACES = [
  "/audit",
  "/system-users",
  "/system-users/user/ion",
  "/system-users/user/postgres",
  "/system-users/new",
  "/system-users/groups",
  "/system-users/groups/docker",
  "/system-users/defaults",
  "/packages",
  "/security",
  "/backups",
  // A new backup's three questions: the flow register, on an empty server.
  "/backups/new",
  "/deploy",
  "/deploy?view=archived",
  "/deploy/notifications",
  "/deploy/credentials",
  "/deploy/variables",
  "/deploy/secret-stores",
  "/deploy/drains",
  "/deploy/new",
  "/account",
  "/account/security",
  "/account/sessions",
  "/account/keys",
  "/account/users",
  "/account/workspace",
  "/dashboard/features",
  "/dashboard/operations",
  "/dashboard/recovery",
  "/dashboard/migration",
  "/welcome",
  "/remote-desktop",
  "/remote-desktop/new",
  "/metrics/alerts",
  "/map",
] as const

/**
 * The deployment pages that need a project to draw anything: the fleet and the
 * archive with rows in them, and every settings page. They are served by the
 * deployment fixture's showcase rather than by `mockShell`, whose empty lists
 * would leave a settings page as a skeleton and a fleet as its empty state —
 * and the controls these checks are about are the ones on the rows: a card's
 * menu, a remove button on a domain, a glyph-only toggle on a variable.
 */
const PROJECT_SURFACES = [
  "/deploy",
  "/deploy?view=archived",
  "/deploy/7/runtime",
  "/deploy/7/settings/general",
  "/deploy/7/settings/build",
  "/deploy/7/settings/runtime",
  "/deploy/7/settings/variables",
  "/deploy/7/settings/domains",
  "/deploy/7/settings/storage",
  "/deploy/7/settings/databases",
  "/deploy/7/settings/automation",
  "/deploy/7/settings/danger",
] as const

for (const route of ["/system-users", "/system-users/groups"]) {
  test(`choice rows keep a visible subject and independent actions as text grows on ${route}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockSystemUsers(page)
    await page.goto(route)
    const cards = page
      .locator("main [data-slot=choice-row]")
      .filter({ has: page.locator("[data-slot=choice-press]") })
    await expect(cards.first()).toBeVisible()
    for (const size of [16, 32]) {
      await page.evaluate((px) => {
        document.documentElement.style.fontSize = px + "px"
      }, size)
      await expect
        .poll(() =>
          cards.evaluateAll((rows) =>
            rows.flatMap((row) => {
              const bounds = row.getBoundingClientRect()
              const name = row.querySelector<HTMLElement>("[data-slot=choice-press]")!
              const target = name.getBoundingClientRect()
              const errors: string[] = []
              if (target.width < 64 || target.height <= 0) errors.push("name")
              for (const button of row.querySelectorAll("button, a[href]")) {
                const box = button.getBoundingClientRect()
                if (button === name || !box.height) continue
                if (
                  box.left < bounds.left - 1 ||
                  box.right > bounds.right + 1 ||
                  (box.top < target.bottom &&
                    box.bottom > target.top &&
                    box.left < target.right &&
                    box.right > target.left)
                ) {
                  errors.push(button.getAttribute("aria-label") || "action")
                }
              }
              return errors
            }),
          ),
        )
        .toEqual([])
      await cards.first().locator("[data-slot=choice-press]").focus()
      await expect(cards.first().locator("[data-slot=choice-press]")).toBeInViewport({ ratio: 1 })
    }
  })
}

test("reading pages begin with content while retaining an accessible page name", async ({
  page,
}) => {
  await mockShell(page)

  for (const path of ["/audit", "/account", "/deploy"]) {
    await page.goto(path)
    const surface = page.locator("[data-slot=page]").first()
    await expect(surface).toBeVisible()
    await expect(surface.locator("[data-slot=page-header]")).toHaveCount(0)
    await expect(surface.locator("[data-slot=page-context]")).toHaveCount(0)
    await expect(surface.getByRole("heading", { level: 1 })).toHaveClass(/sr-only/)
    if (path === "/deploy") {
      await page.screenshot({ path: "test-results/page-context-deploy-1280.png", fullPage: true })
    }
  }
})

/** Every visible button with no text of its own and no name from anywhere else. */
function unnamedControls(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>("button, [role='button']")) {
      if (el.offsetParent === null && el.getAttribute("aria-hidden") !== "true") continue
      const text = (el.textContent ?? "").trim()
      if (text.length > 0) continue
      const named =
        el.getAttribute("aria-label") ||
        el.getAttribute("aria-labelledby") ||
        el.querySelector(".sr-only")
      if (!named) bad.push(el.outerHTML.slice(0, 160))
    }
    return bad
  })
}

/**
 * Text a centred row sets off its own centre line. A bare span, link or cell in
 * a flex row is a block that keeps the line box it inherits — the page's 16px
 * one where nothing set another — so a 12px status inside it rests on that
 * box's baseline, three pixels below the button beside it. The database strip,
 * a deployment's route and certificate columns and the pending-changes link
 * all shipped that way; the box has to be a flex box, or carry its content's
 * own type size.
 */
function offCentreText(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = []
    for (const item of document.querySelectorAll<HTMLElement>("body *")) {
      const row = item.parentElement
      if (!row) continue
      const rowStyle = getComputedStyle(row)
      if (!rowStyle.display.endsWith("flex") || !rowStyle.flexDirection.startsWith("row")) continue
      const style = getComputedStyle(item)
      const align = ["auto", "normal"].includes(style.alignSelf)
        ? rowStyle.alignItems
        : style.alignSelf
      if (align !== "center" || style.display !== "block" || style.position === "absolute") continue
      // A glyph that turns has no centre line to be off: its ink is wherever the
      // turn has it at that instant, and under load this caught a spinner mid-turn.
      if (style.animationName !== "none" && style.animationIterationCount === "infinite") continue
      const box = item.getBoundingClientRect()
      if (box.height < 2 || box.width < 2) continue
      const blocks = [...item.children].some((child) => {
        const display = getComputedStyle(child).display
        return display !== "none" && !display.startsWith("inline")
      })
      if (blocks) continue
      const range = document.createRange()
      range.selectNodeContents(item)
      const ink = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
      if (ink.length === 0) continue
      const top = Math.min(...ink.map((r) => r.top))
      const bottom = Math.max(...ink.map((r) => r.bottom))
      const offset = (top + bottom) / 2 - (box.top + box.bottom) / 2
      if (Math.abs(offset) >= 1.5) {
        bad.push(`${offset.toFixed(1)}px ${item.outerHTML.slice(0, 140)}`)
      }
    }
    return bad
  })
}

/** The registers the page elements declare, and how many flow panels are drawn. */
async function registers(page: Page) {
  // networkidle says the requests are done, not that React has committed the
  // page that the last answer unlocked; on a loaded runner the walk read the
  // DOM a beat too early and reported a page that was there a moment later.
  await page.waitForSelector("[data-slot='page']", { timeout: 5_000 }).catch(() => undefined)
  return page.evaluate(() => {
    const pages = [...document.querySelectorAll<HTMLElement>("[data-slot='page']")]
    return {
      registers: pages.map((el) => el.dataset.register ?? "(unset)"),
      panels: document.querySelectorAll("[data-slot='flow-panel']").length,
    }
  })
}

/**
 * Rule 5: selection, hover and focus are three different mechanisms, so a
 * control can be all three at once and stay readable. Every one of them was
 * `bg-row-hover` on an activatable row, and the focus ring did not exist.
 *
 * Checked against a probe carrying the shipped classes rather than against a
 * specific table, because the contract belongs to `focus-ring-inset` and to
 * `TableRow`, not to whichever page happens to have rows in it today. The probe
 * is a real `<tr>` in a real `<table>`, so the rule is evaluated exactly as the
 * browser evaluates it on the product's own rows.
 */
test("hover, selection and focus are three different marks on a row", async ({ page }) => {
  await mockShell(page)
  await page.goto("/audit")
  await page.waitForLoadState("networkidle")

  // A real `<tr>` in a real `<table>`, carrying exactly the classes `TableRow`
  // ships, so the rule is evaluated the way the browser evaluates it on the
  // product's own rows.
  await page.evaluate(() => {
    const table = document.createElement("table")
    table.style.position = "fixed"
    table.style.top = "0"
    const body = document.createElement("tbody")
    const tr = document.createElement("tr")
    tr.id = "ds-probe-row"
    tr.setAttribute("data-slot", "table-row")
    tr.className =
      "border-b border-hairline transition-colors hover:bg-row-hover data-[state=selected]:bg-transparent cursor-pointer focus-ring-inset"
    tr.tabIndex = 0
    tr.innerHTML = "<td>row</td>"
    body.append(tr)
    table.append(body)
    document.body.append(table)
  })

  const read = () =>
    page.locator("#ds-probe-row").evaluate((el) => {
      const s = getComputedStyle(el)
      return {
        background: s.backgroundColor,
        outlineStyle: s.outlineStyle,
        outlineWidth: s.outlineWidth,
        outlineColor: s.outlineColor,
      }
    })

  // Park the pointer away from the probe. It is `position: fixed; top: 0`, which
  // is where Playwright's virtual mouse also starts, so without this the row is
  // hovered — and whether the browser has hit-tested it yet decides whether the
  // resting read already carries the hover wash. That race is what made this
  // assertion fail intermittently on an otherwise correct row.
  await page.mouse.move(900, 700)
  const atRest = await read()
  // `:focus-visible` follows the browser's own modality heuristic, so the focus
  // has to arrive by keyboard. A programmatic `.focus()` alone does not match
  // it, and a test that used one would pass against a ring that no keyboard
  // user ever sees.
  await page.keyboard.press("Tab")
  await page.locator("#ds-probe-row").focus()
  const whenFocused = await read()

  // The resting outline is transparent and the focused one is painted. Compared
  // against each other rather than against a literal: the computed colour comes
  // back in whichever space the browser resolved the token into, which differs
  // between a page whose theme block has loaded and one whose has not.
  expect(whenFocused.outlineStyle).not.toBe("none")
  expect(parseFloat(whenFocused.outlineWidth)).toBeGreaterThan(0)
  expect(whenFocused.outlineColor).not.toBe(atRest.outlineColor)
  // Focus does not repaint the row, so it cannot be mistaken for hover.
  expect(whenFocused.background).toBe(atRest.background)

  // Selection is a fill, and a different one from hover. It used to be
  // `bg-row-hover` — the value hover already uses — which left the two
  // indistinguishable.
  //
  // Read off rendered rows rather than by scanning stylesheet text: Tailwind v4
  // emits its utilities inside `@layer` blocks whose contents the CSSOM does not
  // expose as enumerable rules, so a `cssText` scan reports nothing on a page
  // whose CSS is demonstrably correct. What the assertion is about is the colour
  // a reader sees, which is what `getComputedStyle` answers.
  const fills = await page.evaluate(() => {
    const paint = (attrs: Record<string, string>) => {
      const table = document.createElement("table")
      table.style.cssText = "position:fixed;top:0;left:0"
      const body = document.createElement("tbody")
      const tr = document.createElement("tr")
      tr.className =
        "border-b border-hairline transition-colors hover:bg-row-hover data-[state=selected]:bg-transparent data-[state=selected]:*:before:bg-chosen"
      for (const [k, v] of Object.entries(attrs)) tr.setAttribute(k, v)
      tr.innerHTML = "<td>row</td>"
      body.append(tr)
      table.append(body)
      document.body.append(table)
      // The chosen fill is drawn behind each cell, so that it can be rounded.
      const bg = getComputedStyle(tr.cells[0], "::before").backgroundColor
      table.remove()
      return bg
    }
    // The hover value is read from a `--row-hover` probe rather than by moving
    // the pointer, so the two colours are compared without a hit-test race.
    const swatch = document.createElement("div")
    swatch.className = "bg-row-hover"
    document.body.append(swatch)
    const hover = getComputedStyle(swatch).backgroundColor
    swatch.remove()
    return { rest: paint({}), selected: paint({ "data-state": "selected" }), hover }
  })

  expect(fills.selected, "no fill defined for a selected row").not.toBe(fills.rest)
  expect(fills.selected, "selection paints the hover value").not.toBe(fills.hover)
})

/**
 * The same rule on the rail, read off the product's own rows rather than a
 * probe: every sidebar class list carried `outline-hidden` after `focus-ring`,
 * which set the outline's style back to none, so a keyboard walked through
 * every page's navigation with nothing on screen saying where it was.
 */
test("a sidebar row shows the keyboard where it is", async ({ page }) => {
  await mockShell(page)
  await page.goto("/audit")
  const rows = page.locator(
    '[data-slot="sidebar"] :is([data-slot="sidebar-menu-button"], [data-slot="sidebar-menu-sub-button"], [data-slot="sidebar-menu-action"], [data-slot="sidebar-group-action"])',
  )
  // The audit log opens the rail on its own group; the whole rail is the walk.
  await page.locator('[data-slot="sidebar"]').getByText("All pages").click()
  await expect.poll(() => rows.count()).toBeGreaterThan(5)
  await page.mouse.move(900, 700)

  // `:focus-visible` needs the focus to have come from the keyboard (see the
  // row test above), so one Tab sets the modality and each row is then focused
  // in turn, as Tab itself would reach it.
  await page.keyboard.press("Tab")
  const marks = await rows.evaluateAll((elements) =>
    elements
      .filter((el): el is HTMLElement => el instanceof HTMLElement && el.offsetParent !== null)
      .map((el) => {
        const outline = () => {
          const s = getComputedStyle(el)
          return { style: s.outlineStyle, width: parseFloat(s.outlineWidth), color: s.outlineColor }
        }
        ;(document.activeElement as HTMLElement | null)?.blur()
        const rest = outline()
        el.focus()
        return {
          row: el.textContent?.trim() || el.getAttribute("aria-label") || el.dataset.slot,
          visible: el.matches(":focus-visible"),
          rest,
          focused: outline(),
        }
      }),
  )

  expect(marks.length).toBeGreaterThan(5)
  for (const mark of marks) {
    expect(mark.visible, `${mark.row} takes keyboard focus`).toBe(true)
    expect(mark.focused.style, `${mark.row} draws no outline when focused`).not.toBe("none")
    expect(mark.focused.width, `${mark.row} has no ring width`).toBeGreaterThan(0)
    expect(mark.focused.color, `${mark.row} is the same focused as at rest`).not.toBe(
      mark.rest.color,
    )
  }
})

/**
 * `IconAction` exists so that an icon-only control carries its label in a
 * tooltip *and* in `aria-label`. A native `title` is neither: the browser holds
 * it back for about a second, and a screen reader announces it only weakly.
 */
for (const path of SURFACES) {
  test(`every icon-only control on ${path} has an accessible name`, async ({ page }) => {
    await mockShell(page)
    await page.goto(path)
    await page.waitForLoadState("networkidle")

    const unnamed = await unnamedControls(page)
    expect(unnamed, `unlabelled icon-only controls on ${path}`).toEqual([])
  })
}

for (const path of PROJECT_SURFACES) {
  test(`every icon-only control on ${path} has an accessible name, with a project`, async ({
    page,
  }) => {
    await mockProject(page, { showcase: true })
    await page.goto(path)
    await page.waitForLoadState("networkidle")

    const unnamed = await unnamedControls(page)
    expect(unnamed, `unlabelled icon-only controls on ${path}`).toEqual([])
  })
}

/**
 * The same rule at a phone's width, where the deployment pages trade words
 * for glyphs: a toggle that reads "HTTPS" at 1280 is a padlock at 390, and a
 * padlock with no name is a button a screen reader calls "button".
 */
test.describe("at a phone's width", () => {
  test.use({ viewport: { width: 390, height: 844 } })

  for (const path of PROJECT_SURFACES) {
    test(`every icon-only control on ${path} has an accessible name`, async ({ page }) => {
      await mockProject(page, { showcase: true })
      await page.goto(path)
      await page.waitForLoadState("networkidle")

      const unnamed = await unnamedControls(page)
      expect(unnamed, `unlabelled icon-only controls on ${path} at 390`).toEqual([])
    })
  }
})

/**
 * A database's pages need a connection to draw anything — its strip, its
 * rail, the page under them — so they are walked with the database fixture,
 * on a connection that carries both of its labels: the strip's tags, its
 * status and its three controls are the row these rules are most easily
 * broken on, and they are on every page.
 */
const LABELLED = { rows: { 1: { environment: "production", readOnly: true } } }

/**
 * The pages of one item that 0.8.7 made where a sheet was: a PM2 application,
 * a volume, an image, a network, a package, a jail, a DNS engine, a database
 * account, statement, table and session. Under `mockShell`'s empty lists each
 * is its "no such thing" screen (a package's page was left out of `SURFACES`
 * for that), so the rules were never checked on the page itself. Each is
 * opened here with what its own spec gives it to draw.
 */
const ITEM_SURFACES: [path: string, mock: (page: Page) => Promise<unknown>][] = [
  ["/processes/pm2/api", (page) => mockPM2(page)],
  [
    "/docker/volumes/shop_pgdata",
    async (page) => {
      await mockVolumes(page)
      await mockJobs(page)
    },
  ],
  [`/docker/images/${IMAGES[0].id.replace(/^sha256:/, "")}`, (page) => mockImages(page)],
  ["/docker/networks/shop_backend", (page) => mockNetworkPage(page)],
  ["/packages/nginx", (page) => mockPackages(page)],
  ["/security/intrusion/jails/sshd", (page) => mockIntrusion(page)],
  ["/network/dns/services/dns-fixture", (page) => mockDNSServicePage(page)],
  ["/databases/1/access/app", (page) => mockDatabases(page, LABELLED)],
  ["/databases/1/performance/statements/s2", (page) => mockDatabases(page, LABELLED)],
  ["/databases/1/performance/tables/public.orders", (page) => mockDatabases(page, LABELLED)],
  ["/databases/1/performance/sessions/52", (page) => mockDatabases(page, LABELLED)],
  ["/github/northwind/api?account=1", (page) => mockGitHubRepo(page)],
  // Its Commits workbench: the branches beside the picked branch's history.
  ["/github/northwind/api?account=1&tab=commits", (page) => mockGitHubRepo(page)],
  // Its Actions workbench: the workflows beside their runs, the run verbs drawn.
  ["/github/northwind/api?account=1&tab=actions&workflow=701", (page) => mockGitHubRepo(page)],
  // Its Access, as a role that has acts held (each with its ⓘ) and as an admin's people.
  ["/github/acme-labs/design-system?account=1&tab=access", (page) => mockGitHubRepo(page)],
  ["/github/northwind/api?account=1&tab=access", (page) => mockGitHubRepo(page)],
  ["/github/northwind/api?account=1&tab=settings", (page) => mockGitHubRepo(page)],
  ["/github", (page) => mockGitHubPage(page)],
  // A backup job's settings: three sections under the save bar, a page to read and change.
  ["/backups/1/edit", (page) => mockWorkbench(page)],
  ["/deploy/7/deployments/compare?environment=12&from=19&to=20", (page) => mockProject(page)],
  // A stack project's page, with something for the person to do on it, so
  // its notices, its service cards and its accounts are all drawn.
  ["/deploy/7/stack", (page) => mockStackProject(page, { state: stackState("action_required") })],
  // Its media sources, the list and one source's form with the catalogue as its rail.
  ...["/deploy/7/stack/sources", "/deploy/7/stack/sources?definition=torznab"].map(
    (path): [string, (page: Page) => Promise<unknown>] => [
      path,
      async (page) => {
        await mockStackProject(page, { state: stackState("action_required") })
        await mockStackSources(page, {
          sources: [
            {
              id: 3,
              name: "Public Domain Archive",
              definition: "publicdomainarchive",
              privacy: "public",
              protocol: "torrent",
              enabled: true,
            },
          ],
        })
      },
    ],
  ),
]

for (const [label, viewport] of [
  ["", { width: 1280, height: 800 }],
  [" at a phone's width", { width: 390, height: 844 }],
] as const) {
  for (const [path, mock] of ITEM_SURFACES) {
    test(`${path}, an item's page, keeps the rules${label}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await mock(page)
      await page.goto(path)
      await page.waitForLoadState("networkidle")
      await expect(page.locator("[data-slot=page]").first()).toBeVisible({ timeout: 15_000 })
      // A figure that has just landed is four pixels into its rise, and off any line.
      await risen(page)

      expect(await unnamedControls(page), `unlabelled icon-only controls on ${path}`).toEqual([])
      expect(await offCentreText(page), `text off its row's centre line on ${path}`).toEqual([])
      expect(await colouredPills(page), `coloured pills on ${path}`).toEqual([])
      const seen = await registers(page)
      expectOneRegister(path, seen)
      expect(seen.registers, `${path} is a page that reports`).not.toContain("flow")
      const sideways = await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll("[data-slot=page]")]
          .map((el) => el.parentElement ?? el)
          .some((el) => el.scrollWidth > el.clientWidth + 1),
      )
      expect(sideways, `${path} scrolls sideways`).toBe(false)
    })
  }
}

for (const [label, viewport] of [
  ["", { width: 1280, height: 800 }],
  [" at a phone's width", { width: 390, height: 844 }],
] as const) {
  test(`the databases pages keep the rules${label}`, async ({ page }) => {
    test.setTimeout(DATABASE_SURFACES.length * 10_000)
    await page.setViewportSize(viewport)
    await mockDatabases(page, LABELLED)

    for (const path of DATABASE_SURFACES) {
      await page.goto(path)
      await page.waitForLoadState("networkidle")
      await expect(page.locator("[data-slot=page]").first()).toBeVisible({ timeout: 15_000 })

      expect(await unnamedControls(page), `unlabelled icon-only controls on ${path}`).toEqual([])
      expect(await offCentreText(page), `text off its row's centre line on ${path}`).toEqual([])
      expect(await colouredPills(page), `coloured pills on ${path}`).toEqual([])
      const seen = await registers(page)
      expectOneRegister(path, seen)
      // Adding a database and bringing one over from another server are the
      // section's sequences with an outcome.
      expect(seen.registers.includes("flow"), `${path} is in the wrong register`).toBe(
        path === "/databases/new" || path === "/databases/1/import",
      )
      const sideways = await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll("[data-slot=page]")]
          .map((el) => el.parentElement ?? el)
          .some((el) => el.scrollWidth > el.clientWidth + 1),
      )
      expect(sideways, `${path} scrolls sideways`).toBe(false)
    }
  })

  test(`a database's switcher and its Connect popover keep the rules${label}`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await mockDatabases(page, LABELLED)
    await page.goto("/databases/1/performance")

    await page.getByRole("button", { name: /^Database: shop/ }).click()
    await expect(page.getByRole("option").first()).toBeVisible()
    await page.waitForLoadState("networkidle")
    expect(await unnamedControls(page), "unlabelled controls in the switcher").toEqual([])
    expect(await offCentreText(page), "text off its centre line in the switcher").toEqual([])
    expect(await colouredPills(page), "a coloured pill in the switcher").toEqual([])
    await page.keyboard.press("Escape")

    await page.getByRole("button", { name: "Connect" }).click()
    await expect(page.locator("[data-slot=connection-string]")).toBeVisible()
    await page.waitForLoadState("networkidle")
    expect(await unnamedControls(page), "unlabelled controls in Connect").toEqual([])
    expect(await offCentreText(page), "text off its centre line in Connect").toEqual([])
    expect(await colouredPills(page), "a coloured pill in Connect").toEqual([])
  })
}

/**
 * A new backup is §17's flow page, three questions in `?step=`: each step is
 * walked with a server that has things to pick and places in use, its folds
 * open, and held to the rules with one foreground and one brand command.
 */
for (const [label, viewport] of [
  ["", { width: 1280, height: 900 }],
  [" at a phone's width", { width: 390, height: 844 }],
] as const) {
  for (const [path, mock] of [
    ["/backups/import", mockWorkbench],
    ["/proxy/new", mockShowcase],
  ] as const) {
    test(`${path} opens as a guided flow${label}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await mock(page)
      await page.goto(path)
      await expect(page.locator("[data-slot=flow-panel]")).toBeVisible()
      await page.waitForLoadState("networkidle")
      const seen = await registers(page)
      expectOneRegister(path, seen)
      expect(seen.registers).toEqual(["flow"])
      expect(await unnamedControls(page)).toEqual([])
      expect(await offCentreText(page)).toEqual([])
      expect(await colouredPills(page)).toEqual([])
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        viewport.width,
      )
    })
  }

  test(`a new backup keeps the rules at every step${label}`, async ({ page }) => {
    test.setTimeout(90_000)
    await page.setViewportSize(viewport)
    await mockWorkbench(page)
    await page.goto("/backups/new?resource=proxy%3Acaddy")
    const asked = page.getByRole("heading", { level: 1 })
    for (const [step, question, fold] of [
      ["what", "What do you want to back up?", /^Options/],
      ["where", "Where should the copies go?", null],
      ["when", "When should it run?", /^Recovery check/],
    ] as const) {
      await expect(asked, step).toHaveText(question)
      if (fold) await page.getByRole("button", { name: fold }).click()
      await page.waitForLoadState("networkidle")
      await risen(page)
      const what = `/backups/new at ${step}${label}`
      expect(await unnamedControls(page), `unlabelled icon-only controls on ${what}`).toEqual([])
      expect(await offCentreText(page), `text off its row's centre line on ${what}`).toEqual([])
      expect(await colouredPills(page), `coloured pills on ${what}`).toEqual([])
      const seen = await registers(page)
      expectOneRegister(what, seen)
      expect(seen.registers, `${what} is a flow page`).toEqual(["flow"])
      expect(seen.panels, `${what} has its one foreground`).toBe(1)
      await expect(
        page.locator("[data-slot=page] [data-slot=button][data-variant=default]:visible"),
        `${what} has one brand command`,
      ).toHaveCount(1)
      expect(await headings(page).then((all) => all.filter((h) => h.level === 1).length)).toBe(1)
      const sideways = await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll("[data-slot=page]")]
          .map((el) => el.parentElement ?? el)
          .some((el) => el.scrollWidth > el.clientWidth + 1),
      )
      expect(sideways, `${what} scrolls sideways`).toBe(false)
      if (step !== "when") {
        await page
          .locator("[data-slot=flow-actions]")
          .getByRole("button", { name: "Continue", exact: true })
          .click()
      }
    }
  })
}

/**
 * The reveal rule's touch clause. A cluster shown only on `group-hover` is
 * permanently invisible on a device that has no hover, which is how five of
 * these ended up unreachable on a phone.
 */
test.describe("with no hover available", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  for (const path of ["/audit", "/system-users"] as const) {
    test(`row actions on ${path} are visible without a pointer`, async ({ page }) => {
      await mockShell(page)
      await page.goto(path)
      await page.waitForLoadState("networkidle")

      const hidden = await page.evaluate(() => {
        const bad: string[] = []
        for (const el of document.querySelectorAll<HTMLElement>(
          "[data-slot='table-row'] button, [data-slot='table-row'] a",
        )) {
          if (parseFloat(getComputedStyle(el).opacity) < 0.1) {
            bad.push(el.getAttribute("aria-label") ?? el.outerHTML.slice(0, 120))
          }
        }
        return bad
      })
      expect(hidden, `controls hidden behind hover on ${path}`).toEqual([])
    })
  }
})

test("a centred row sets every item's text on its centre line", async ({ page }) => {
  test.setTimeout(SURFACES.length * 10_000)
  await mockShell(page)

  for (const path of SURFACES) {
    await page.goto(path)
    await page.waitForLoadState("networkidle")
    // A figure that has just landed is four pixels into its rise, and off any line.
    await risen(page)
    expect(await offCentreText(page), `text off its row's centre line on ${path}`).toEqual([])
  }
})

test("a centred row sets every item's text on its centre line, with a project", async ({
  page,
}) => {
  test.setTimeout(PROJECT_SURFACES.length * 10_000)
  await mockProject(page, { showcase: true })

  for (const path of PROJECT_SURFACES) {
    await page.goto(path)
    await page.waitForLoadState("networkidle")
    await expect(page.locator("[data-slot=page]").first()).toBeVisible({ timeout: 15_000 })
    // As above: a count that has just landed (Build's "2 reach the build") is mid-rise.
    await risen(page)
    expect(await offCentreText(page), `text off its row's centre line on ${path}`).toEqual([])
  }
})

test("the pill check finds a coloured badge beside a name and leaves what is pressed", async ({
  page,
}) => {
  await page.setContent(`
    <style>
      .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font: 12px/16px sans-serif }
      .far { transform: scale(0.25) }
    </style>
    <span id="wash" class="pill" style="background:oklch(0.7 0.15 150 / 0.15)">Healthy</span>
    <div id="face" class="pill" style="background:linear-gradient(#1573e5,#0a5fcf)">New</div>
    <a href="#row"><span id="row" class="pill" style="background:#ff4245">Failed</span></a>
    <div id="far" class="pill far" style="background:#30d158">Running</div>
    <span id="neutral" class="pill" style="background:rgb(255 255 255 / 0.1)">Running</span>
    <span id="square" class="pill" style="border-radius:6px;background:#30d158">Running</span>
    <span id="dot" class="pill" style="background:#30d158"></span>
    <button id="command" class="pill" style="background:#1573e5">Deploy</button>
    <div id="track" class="pill" style="background:#123a63"><button>One</button></div>
    <div id="card" class="pill far" style="height:90px;border-radius:20px;background:#30d158">api</div>
    <p>api-<mark id="match" style="font-size:12px;border-radius:8px;background:#ffd60a">pro</mark>duction</p>
  `)
  expect((await colouredPills(page)).map((pill) => pill.match(/id="(\w+)"/)![1])).toEqual([
    "wash",
    "face",
    "row",
    "far",
  ])
})

/**
 * A capsule is what a person presses. The one status indicator is a dot and a
 * word, and a fixed property is a squared `Tag`: neither is a coloured pill.
 */
test("no page renders a coloured pill", async ({ page }) => {
  await mockShell(page)
  await page.goto("/audit")
  await page.waitForLoadState("networkidle")

  const pills = await colouredPills(page)
  expect(pills, "coloured pills").toEqual([])
})

/**
 * The deployment pages are where a pill is most tempting — a run's state, a
 * change's kind, a count of pending changes, a strip of outcomes — so each is
 * checked with the rows that would carry one.
 */
for (const path of PROJECT_SURFACES) {
  test(`${path} renders no coloured pill`, async ({ page }) => {
    await mockProject(page, { showcase: true })
    await page.goto(path)
    await page.waitForLoadState("networkidle")

    const pills = await colouredPills(page)
    expect(pills, `coloured pills on ${path}`).toEqual([])
  })
}

/**
 * Credentials drew the GitHub App's setup as numbered filled circles and an
 * installed account as a letter in one, and Notifications drew each channel as
 * a monogram disc — the pill three times over — so both are checked with the
 * showcase's App, accounts and channels in them.
 */
for (const path of ["/deploy/credentials", "/deploy/notifications"]) {
  test(`${path} renders no coloured pill`, async ({ page }) => {
    await mockProject(page, { showcase: true })
    await page.goto(path)
    await page.waitForLoadState("networkidle")

    const pills = await colouredPills(page)
    expect(pills, `coloured pills on ${path}`).toEqual([])
  })
}

/**
 * Motion is a preference, not a per-component decision. The rule lives once at
 * the root of `globals.css`, so a new animation is covered by default.
 */
test("reduced motion is honoured globally", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await mockShell(page)
  await page.goto("/audit")

  const moving = await page.evaluate(() => {
    const bad: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>("*")) {
      const s = getComputedStyle(el)
      if (s.animationName !== "none" && parseFloat(s.animationDuration) > 0.05) {
        bad.push(`${el.tagName}.${el.className} ${s.animationName} ${s.animationDuration}`)
      }
    }
    return bad
  })
  expect(moving, "animations still running under prefers-reduced-motion").toEqual([])

  // Even a very short transition makes the browser animate an inherited
  // change of text size on every descendant. A delay can hold the old size.
  const sizes = await page.evaluate(() => {
    const probe = document.createElement("span")
    probe.style.cssText = "font-size: 16px; transition: font-size 200ms 1s"
    document.body.append(probe)
    const before = getComputedStyle(probe).fontSize
    probe.style.fontSize = "24px"
    const after = getComputedStyle(probe).fontSize
    probe.remove()
    return [before, after]
  })
  expect(sizes).toEqual(["16px", "24px"])
})

/**
 * §11: a wire's pulse says *live* for as long as its page is open, which on a
 * dashboard is all day. So it is the browser's own animation of `transform`,
 * which runs off the main thread, and no script's: until 0.8.6 a JavaScript
 * frame loop rewrote a gradient sixty times a second on every page with a
 * wire on it, and a page that looked still was never idle. The project Overview
 * here has its chain pulsing and asks for no animation frames at all.
 */
test("a wire pulses as the browser's animation, and its page asks for no frames", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const counted = window as unknown as { frames: number }
    counted.frames = 0
    const request = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (callback) => {
      counted.frames++
      return request(callback)
    }
  })
  // The project Overview's chain is the one wiring picture left (§2), and a live release's
  // line to its runtime pulses.
  await mockProject(page, { showcase: true })
  await page.goto("/deploy/7")
  const pulse = page.locator("[data-slot=beam-pulse] rect").first()
  await expect(pulse).toBeAttached()
  const moves = await pulse.evaluate((band) =>
    band.getAnimations().map((pass) => ({
      name: (pass as CSSAnimation).animationName,
      endless: pass.effect?.getComputedTiming().iterations === Infinity,
      moves: [
        ...new Set(
          (pass.effect as KeyframeEffect)
            .getKeyframes()
            .flatMap((frame) => Object.keys(frame))
            .filter((key) => !["offset", "computedOffset", "easing", "composite"].includes(key)),
        ),
      ],
    })),
  )
  expect(moves).toEqual([{ name: "jd-beam", endless: true, moves: ["transform"] }])

  // What arrives with the page (a rise, a figure counting up) has arrived.
  await stillFrame(page)
  await page.evaluate(() => {
    ;(window as unknown as { frames: number }).frames = 0
  })
  // Fixed wait: it is the window the idle frames are counted in.
  await page.waitForTimeout(1000)
  const frames = await page.evaluate(() => (window as unknown as { frames: number }).frames)
  // The loop asked for sixty a second. A poll landing in the second may ask for a few.
  expect(frames, "animation frames asked for in an idle second").toBeLessThan(10)
})

/**
 * §16: a page is in exactly one register, and register B's affordances belong
 * only to the pages that declared it.
 *
 * The section promises this check by name, so it exists rather than being a
 * sentence — an unenforced rule in this document is the drift the whole file
 * was written to stop. Three properties, each of which is a way the register
 * could rot back into the thing it replaced:
 *
 *   a page declares a register, and it is one of the two;
 *   at most one surface per screen carries depth, because a second foreground
 *   is no foreground (§16) — the rule the rollout was most likely to break;
 *   no reading page grows a `FlowPanel`, which is how "just this once" becomes
 *   forty-nine raised surfaces again.
 */
test("every page declares one register, and only a flow page has a foreground", async ({
  page,
}) => {
  // One test walks every surface, so its budget grows with the list: at the
  // default thirty seconds, thirteen pages under a parallel run timed out.
  test.setTimeout(SURFACES.length * 10_000)
  await mockShell(page)

  for (const path of SURFACES) {
    await page.goto(path)
    await page.waitForLoadState("networkidle")
    await expect(page.locator("[data-slot=page]").first()).toBeVisible({ timeout: 15_000 })
    expectOneRegister(path, await registers(page))
    expect(await misranked(page), `a heading as large as the one it is under on ${path}`).toEqual(
      [],
    )
  }
})

/**
 * The deployment settings are §16's named example of a reading page that
 * happens to be editable, and the fleet is one you read — so none of them may
 * grow a foreground, however many lit choices the redesign gives them.
 */
test("the deployment pages are reading pages with no foreground", async ({ page }) => {
  test.setTimeout(PROJECT_SURFACES.length * 10_000)
  await mockProject(page, { showcase: true })

  for (const path of PROJECT_SURFACES) {
    await page.goto(path)
    await page.waitForLoadState("networkidle")
    await expect(page.locator("[data-slot=page]").first()).toBeVisible({ timeout: 15_000 })
    const seen = await registers(page)
    expectOneRegister(path, seen)
    expect(seen.registers, `${path} is not a reading page`).not.toContain("flow")
    expect(await misranked(page), `a heading as large as the one it is under on ${path}`).toEqual(
      [],
    )
  }
})

function expectOneRegister(path: string, seen: { registers: string[]; panels: number }) {
  expect(seen.registers.length, `no page element rendered on ${path}`).toBeGreaterThan(0)
  for (const register of seen.registers) {
    expect(["reading", "flow"], `${path} declares an unknown register`).toContain(register)
  }

  const isFlow = seen.registers.includes("flow")
  // One is the contract; zero is fine, because a flow screen may be a
  // question with a grid of choices under it and no focused surface at all.
  expect(seen.panels, `more than one foreground on ${path}`).toBeLessThanOrEqual(1)
  if (!isFlow) {
    expect(seen.panels, `a reading page drew a flow panel on ${path}`).toBe(0)
  }
}

/**
 * The structure a screen reader walks by: one `h1` on every page, the
 * workbenches that draw no header included; headings that never skip a level,
 * so a settings page's sections sit under its title rather than a step past
 * it; and nothing drawn outside a landmark, which the version beside the
 * wordmark was on every page.
 */
const headings = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("h1, h2, h3, h4, h5, h6")]
      .filter((node) => !node.closest("[hidden], [aria-hidden=true], [role=dialog]"))
      .map((node) => ({ level: Number(node.tagName[1]), text: node.textContent?.trim() ?? "" })),
  )

/**
 * The drawn headings that are as large as the heading they stand under. The
 * eye reads a page's order from size first, so a block inside a section is a
 * step under the section's own title (`foundations/type.md`). Only a heading
 * already at the size of the text under it may match the one above, which is
 * how the last ranks of a rendered document are told apart by weight and ink.
 */
const misranked = (page: Page) =>
  page.evaluate(() => {
    const root = getComputedStyle(document.documentElement)
    const body = parseFloat(root.getPropertyValue("--text-body")) * parseFloat(root.fontSize)
    const above: { level: number; size: number; text: string }[] = []
    const bad: string[] = []
    for (const node of document.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")) {
      if (node.closest("[hidden], [aria-hidden=true], [role=dialog]")) continue
      const box = node.getBoundingClientRect()
      // A page's name can be the identity line's, with its h1 kept for a screen reader.
      if (box.width < 2 || box.height < 2) continue
      const text = node.textContent?.trim() ?? ""
      const level = Number(node.tagName[1])
      const size = parseFloat(getComputedStyle(node).fontSize)
      while (above.length && above[above.length - 1].level >= level) above.pop()
      const parent = above[above.length - 1]
      if (parent && (size > parent.size || (size === parent.size && size > body))) {
        bad.push(`"${text}" ${size}px under "${parent.text}" ${parent.size}px`)
      }
      above.push({ level, size, text })
    }
    return bad
  })

for (const [path, name] of [
  ["/files", "Files"],
  ["/terminal", "Terminal"],
] as const) {
  test(`${path} names itself in one h1 though it draws no header`, async ({ page }) => {
    await mockShell(page)
    await page.goto(path)
    await expect(page.locator("[data-slot=page]").first()).toBeVisible()
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(name)
    expect((await headings(page)).filter((heading) => heading.level === 1)).toHaveLength(1)
  })
}

test("a settings page's sections are the level under its title", async ({ page }) => {
  test.setTimeout(60_000)
  await mockProject(page, { showcase: true })
  for (const path of [
    "/deploy/7/settings/general",
    "/deploy/7/settings/domains",
    "/deploy/7/settings/variables",
  ]) {
    await page.goto(path)
    await page.waitForLoadState("networkidle")
    // The reads have landed; the sections are drawn a moment after, and a
    // block still held under a loading one is not a heading yet.
    await expect(page.locator("[data-slot=page] h2").first()).toBeVisible()
    const seen = await headings(page)
    expect(seen[0]?.level, `${path} does not open on an h1`).toBe(1)
    const skipped = seen.filter(
      (heading, index) => index > 0 && heading.level > seen[index - 1].level + 1,
    )
    expect(skipped, `headings that skip a level on ${path}`).toEqual([])
    expect(seen.filter((heading) => heading.level === 2).length).toBeGreaterThan(0)
  }
})

test("the wordmark's version stands inside a landmark", async ({ page }) => {
  await mockShell(page)
  await page.goto("/audit")
  const banner = page.getByRole("banner")
  await expect(banner).toHaveCount(1)
  await expect(banner).toContainText(/\d+\.\d+\.\d+/)
  await expect(banner.getByRole("button", { name: "Search" })).toBeVisible()
})

test("the contrast helper reads a flat ground, glass, and a face that slides under its label", async ({
  page,
}) => {
  await page.setContent(`
    <style>
      body { margin: 0; background: #fff; color: #f5f5f7; font: 16px/24px sans-serif }
      .bar { position: relative; isolation: isolate; width: 300px; padding: 20px }
      .bar::before {
        content: ""; position: absolute; inset: 0; z-index: -1; background: rgb(34 34 40 / 0.5);
        backdrop-filter: blur(20px) brightness(0.5);
      }
      .track { position: relative; width: 200px; background: #202024 }
      .face { position: absolute; inset: 0; background: #f5f5f7; pointer-events: none }
      .track b { position: relative; color: #111113 }
    </style>
    <p style="margin:0;background:#18181b;color:#a1a1a9">flat</p>
    <div class="bar">glass</div>
    <div class="track"><i class="face"></i><b>slides</b></div>
    <p style="background:#18181b"><button disabled style="background:#18181b">spent</button></p>
    <p style="height:0;overflow:hidden">clipped</p>
  `)
  const read = await inkContrast(page.locator("body"))
  expect(read.map((words) => words.text)).toEqual(["flat", "glass", "slides"])
  const [flat, glass, slides] = read
  expect(flat).toMatchObject({ ratio: 6.9, ink: "#a1a1a9", ground: ["#18181b"] })
  // Half of white, half let through, and half the tint: 255 / 4 + 34 / 2 is 81.
  expect(glass.ground).toEqual(["#515154"])
  expect(glass.ratio).toBeCloseTo(7.26, 1)
  expect(slides.ground).toEqual(["#f5f5f7"])
  expect(slides.ratio).toBeGreaterThan(15)
})

test("faded secondary text keeps 4.5:1 on every ground text is set on", async ({ page }) => {
  await mockShell(page)
  await page.goto("/account")
  await expect(page.locator('[data-slot="page"]')).toBeVisible()

  // The faint ink, and the faded spellings of the muted ink that resolve to
  // it: /60 measured 3.4:1 and /40 2.1:1 before they had a floor.
  const inks = [
    "text-faint",
    "text-muted-foreground/70",
    "text-muted-foreground/60",
    "text-muted-foreground/50",
    "text-muted-foreground/45",
    "text-muted-foreground/40",
  ]
  // A selected row's faint figures sit on --accent, and a placeholder on --field.
  const grounds = [
    "--background",
    "--card",
    "--popover",
    "--muted",
    "--surface-sunken",
    "--field",
    "--accent",
  ]
  await page.evaluate(
    ({ inks, grounds }) => {
      const plates = document.createElement("div")
      plates.id = "jd-plates"
      plates.className = "fixed inset-x-0 top-0 z-overlay"
      plates.innerHTML = grounds
        .map(
          (ground) =>
            `<p style="background:var(${ground})">${inks
              .map((ink) => `<span class="text-micro ${ink}">${ink} ${ground}</span>`)
              .join(" ")}</p>`,
        )
        .join("")
      document.body.append(plates)
    },
    { inks, grounds },
  )
  const plates = page.locator("#jd-plates")
  const measured = await inkContrast(plates)
  expect(measured).toHaveLength(inks.length * grounds.length)
  expect(measured.filter((words) => words.ratio < 4.5)).toEqual([])
  await plates.evaluate((element) => element.remove())
  // The token is the floor, not a second muted: on the window it is the faint
  // ink's 6.4:1, under the muted ink's 7.7:1.
  const onPage = measured.find((words) => words.text === "text-faint --background")!
  expect(onPage.ratio).toBeGreaterThan(6)
  expect(onPage.ratio).toBeLessThan(7)

  // A glyph keeps its fade, and a colour asked for on hover still wins.
  const kept = await page.evaluate(() => {
    const colour = (markup: string) => {
      const holder = document.createElement("div")
      holder.innerHTML = markup
      document.body.append(holder)
      const value = getComputedStyle(holder.firstElementChild!).color
      holder.remove()
      return value
    }
    return {
      word: colour('<span class="text-muted-foreground/60">x</span>'),
      faint: colour('<span class="text-faint">x</span>'),
      glyph: colour('<svg class="text-muted-foreground/60"></svg>'),
    }
  })
  expect(kept.word).toBe(kept.faint)
  expect(kept.glyph).not.toBe(kept.faint)
  await page.evaluate(() => {
    const probe = document.createElement("button")
    probe.id = "jd-hover-probe"
    probe.className = "fixed top-0 left-0 z-50 text-muted-foreground/60 hover:text-foreground"
    probe.textContent = "probe"
    document.body.append(probe)
  })
  await page.hover("#jd-hover-probe")
  expect(
    await page.evaluate(() => {
      const probe = document.getElementById("jd-hover-probe")!
      const ink = document.createElement("span")
      ink.className = "text-foreground"
      document.body.append(ink)
      return getComputedStyle(probe).color === getComputedStyle(ink).color
    }),
  ).toBe(true)
})

test("a row's verb at rest and a tab's count are still text: 4.5:1", async ({ page }) => {
  await mockShell(page)
  await page.route("**/api/v1/account/sessions", (route) =>
    json(route, [
      {
        id: "this",
        userId: 1,
        twoFactorPassed: true,
        ip: "203.0.113.7",
        userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/141.0",
        createdAt: now,
        lastSeenAt: now,
        expiresAt: now,
        current: true,
      },
      {
        id: "other",
        userId: 1,
        twoFactorPassed: true,
        ip: "198.51.100.9",
        userAgent: "Mozilla/5.0 (Macintosh) Safari/605.1.15",
        createdAt: now,
        lastSeenAt: now,
        expiresAt: now,
        current: false,
      },
    ]),
  )
  await page.goto("/account/sessions")
  // `exact`: the verb's accessible name says which session, and the page's own
  // "Sign out other sessions" is another button.
  const verb = page.getByText("Sign out", { exact: true }).first()
  await expect(verb).toBeVisible()
  await risen(page)
  const colour = (words: Locator) => words.evaluate((node) => getComputedStyle(node).color)
  // At rest, with the pointer nowhere near the row: red words on a grey button
  // are not dimmed with the row, which would leave faint words on a filled face.
  await page.mouse.move(0, 0)
  await expectReadable(verb, "a row's red verb at rest")
  const red = await colour(verb)
  await verb.hover()
  await page.waitForTimeout(300)
  expect(await colour(verb)).toBe(red)

  // A verb with no face of its own is faint until the pointer is on its row,
  // and faint is still text: drawn at 55%, a red one measured 2.3:1.
  await page.evaluate(() => {
    const row = document.createElement("div")
    row.className = "group"
    row.innerHTML =
      '<span class="row-dim"><button id="jd-verb-probe" data-variant="ghost" class="text-foreground">Edit</button></span>'
    document.querySelector('[data-slot="page"]')!.append(row)
  })
  const quiet = page.locator("#jd-verb-probe")
  await quiet.scrollIntoViewIfNeeded()
  await page.mouse.move(0, 0)
  await expectReadable(quiet, "a row's verb at rest")
  const resting = await colour(quiet)
  await quiet.hover()
  await expect.poll(() => colour(quiet)).not.toBe(resting)

  // The count in an unselected chip: 60% of the muted ink was 3.4:1 at 10px.
  await page.evaluate(() => {
    const chip = document.createElement("div")
    chip.className = "text-muted-foreground"
    chip.innerHTML =
      '<span id="jd-count-probe" class="numeric text-micro tabular-nums opacity-80">13</span>'
    document.querySelector('[data-slot="page"]')!.append(chip)
  })
  const count = page.locator("#jd-count-probe")
  await count.scrollIntoViewIfNeeded()
  await expectReadable(count, "the count in a chip that is not chosen")
})

/**
 * What a reader may have under something that floats. A blur only averages, so
 * plain white is the worst ground for light text, and black shows whether the
 * glass still has a colour of its own.
 */
const UNDER = {
  "a white picture": "#fff",
  "a bright chart":
    "repeating-linear-gradient(90deg, #ffd60a 0 24px, #fff 24px 40px, #30d158 40px 64px, #ff375f 64px 88px, #0a84ff 88px 112px)",
  "a black page": "#000",
}

/** Covers the page, under everything that floats over it. */
const layUnder = (page: Page, ground: string) =>
  page.evaluate(async (ground) => {
    const plate = document.getElementById("jd-under") ?? document.createElement("div")
    plate.id = "jd-under"
    plate.style.cssText = `position: fixed; inset: 0; z-index: 39; background: ${ground}`
    document.querySelector("[data-slot=sidebar-inset]")!.append(plate)
    await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)))
  }, ground)

/** The four things that float, each as a person meets it. */
const FLOATING: {
  name: string
  path: string
  width: number
  /** It lies over the page for a moment, so it is one more than the page has at rest. */
  open: boolean
  show: (page: Page) => Promise<Locator>
}[] = [
  {
    name: "a menu",
    path: "/deploy/7",
    width: 1440,
    open: true,
    show: async (page) => {
      await page.getByRole("button", { name: "More actions" }).first().click()
      return page.getByRole("menu")
    },
  },
  {
    name: "a dialog",
    path: "/deploy/7/settings/domains",
    width: 1440,
    open: true,
    show: async (page) => {
      await page.getByRole("button", { name: "Add domain" }).first().click()
      return page.getByRole("dialog")
    },
  },
  {
    name: "the save bar",
    path: "/deploy/7/settings/general",
    width: 1440,
    open: false,
    show: async (page) => {
      await page.getByRole("textbox", { name: "Project name", exact: true }).fill("shop-front")
      return page.getByRole("region", { name: "Save changes" })
    },
  },
  {
    name: "a phone's tab bar",
    path: "/deploy/7",
    width: 390,
    open: false,
    // The one bar with the app's sections in it, named by them.
    show: async (page) =>
      page.getByRole("navigation").filter({ has: page.getByText("More", { exact: true }) }),
  },
]

for (const { name, path, width, open, show } of FLOATING) {
  test.describe(name, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width < 640 })
    // A picture and a reading per ground: half a minute on a busy machine.
    test.describe.configure({ timeout: 90_000 })

    const shown = async (page: Page) => {
      await mockProject(page, { showcase: true })
      await page.goto(path)
      await page.waitForLoadState("networkidle")
      const surface = await show(page)
      await expect(surface).toBeVisible()
      await page.mouse.move(0, 0)
      await stillFrame(page)
      return surface
    }

    test("is glass, within the budget, and its words read over anything", async ({ page }) => {
      const surface = await shown(page)
      for (const [under, ground] of Object.entries(UNDER)) {
        await layUnder(page, ground)
        await expectReadable(surface, `${name} over ${under}`)
      }
      await expectGlassBudget(page, name, { open })
      expect(await liveGlass(surface), `${name} is not glass`).not.toEqual([])
    })

    test("is solid, with an edge, for a reader who asks for it", async ({ page }) => {
      const surface = await shown(page)
      await layUnder(page, UNDER["a white picture"])
      const cdp = await page.context().newCDPSession(page)
      const asks: Record<string, (on: boolean) => Promise<unknown>> = {
        "reduced transparency": (on) =>
          cdp.send("Emulation.setEmulatedMedia", {
            features: on ? [{ name: "prefers-reduced-transparency", value: "reduce" }] : [],
          }),
        "the dashboard's own switch": (on) =>
          page.evaluate(
            (glass) => document.documentElement.setAttribute("data-glass", glass),
            on ? "solid" : "",
          ),
        "increased contrast": (on) =>
          page.emulateMedia({ contrast: on ? "more" : "no-preference" }),
        "forced colours": (on) => page.emulateMedia({ forcedColors: on ? "active" : "none" }),
      }
      for (const [asked, ask] of Object.entries(asks)) {
        await ask(true)
        await stillFrame(page)
        expect(await liveGlass(page), `still see-through under ${asked}`).toEqual([])
        await expectReadable(surface, `${name} under ${asked}`)
        // A line round it, drawn as a border or as an inset shadow.
        const edge = await surface.evaluate((element) =>
          [undefined, "::before"].some((part) => {
            const style = getComputedStyle(element, part)
            const border =
              style.borderTopStyle !== "none" &&
              parseFloat(style.borderTopWidth) > 0 &&
              !/^rgba\(.*, 0\)$|^transparent$/.test(style.borderTopColor)
            return border || style.boxShadow.includes("inset")
          }),
        )
        expect(edge, `${name} has no edge under ${asked}`).toBe(true)
        await ask(false)
      }
    })
  })
}

test("no page at rest blurs more than a phone's tab bar and its search button", async ({
  page,
}) => {
  test.setTimeout(SURFACES.length * 10_000)
  await page.setViewportSize({ width: 390, height: 844 })
  await mockShell(page)
  for (const path of SURFACES) {
    await page.goto(path)
    await page.waitForLoadState("networkidle")
    await expectGlassBudget(page, path)
  }
})

/**
 * Nothing already on a page moves while the page loads. Eight pages did: a
 * block was a skeleton shorter than what replaced it, or was not there until
 * its read answered, and everything under it was pushed down when it landed,
 * past a quarter of the window on Certificates. The fixtures answer every
 * read at once, which hides it, so the reads are made to land apart, in one
 * order and then in the other (`watchShifts`), and the browser's own measure
 * of what moved is held to the budget, at a desk's width and at a phone's.
 */
const ARRIVING: [path: string, mock: (page: Page) => Promise<unknown>][] = [
  ["/audit", mockShell],
  ["/backups", (page) => mockWorkbench(page)],
  ["/deploy/credentials", mockShell],
  ["/proxy/certificates", (page) => mockProxy(page, { included: true })],
  ["/security/intrusion", (page) => mockIntrusion(page)],
  ["/security/ssh", (page) => mockIntrusion(page)],
  ["/security", (page) => mockLogins(page)],
  ["/security/logins", (page) => mockLogins(page)],
  [
    "/network/firewall",
    // With a way in to preserve: the block that lists them is not on the page
    // until its read answers, and stands over the rules.
    (page) =>
      mockNetwork(page, [], {
        overrides: {
          "/firewall/access": {
            checks: [
              {
                name: "This dashboard",
                port: 18443,
                protocol: "tcp",
                family: "ipv4",
                source: "100.64.0.0/10",
                required: true,
                verdict: "admitted",
                reason: "rule 2 admits it",
              },
              {
                name: "SSH",
                port: 22,
                protocol: "tcp",
                family: "ipv4",
                source: "Anywhere",
                required: true,
                verdict: "admitted",
                reason: "rule 1 admits it",
              },
            ],
          },
        },
      }),
  ],
  ["/network/dns", (page) => mockNetwork(page)],
  ["/network/interfaces", (page) => mockNetwork(page)],
  ["/github", (page) => mockGitHubPage(page)],
]

for (const [label, viewport] of [
  ["", { width: 1280, height: 800 }],
  [" on a phone", { width: 390, height: 844 }],
] as const) {
  for (const [path, mock] of ARRIVING) {
    test(`nothing on ${path} moves while its reads land${label}`, async ({ page }) => {
      test.setTimeout(90_000)
      await page.setViewportSize(viewport)
      await mock(page)
      const shifts = await watchShifts(page)
      for (const order of ["forward", "backward"] as const) {
        shifts.arrive(order)
        await page.goto(path)
        await expect(page.locator("[data-slot=page]").first()).toBeVisible()
        const { total, shifts: moved } = await shifts.moved()
        expect(
          total,
          `${path} moved by ${total.toFixed(3)} with its reads landing ${order}: ${JSON.stringify(moved)}`,
        ).toBeLessThan(SHIFT_BUDGET)
      }
    })
  }
}

/**
 * On a phone an identity header is one row over one line of facts, and what
 * does not fit is cut a whole fact at a time. A fact drawn in the warning or
 * the danger ink is the one that asks for something, so it leads the line
 * and is never the one cut. One left off a phone on purpose (`max-sm:hidden`,
 * because the state beside the name says it) is not cut: it is not drawn.
 * The pages are the ones whose fixtures put such a fact on the line.
 */
const TONED_LINES: [path: string, mock: (page: Page) => Promise<unknown>][] = [
  ["/proxy", (page) => mockProxy(page, { included: true })],
  ["/proxy/certificates", (page) => mockProxy(page, { included: true })],
  ["/packages", (page) => mockPackages(page)],
]

const clippedToneFacts = (page: Page) =>
  page.evaluate(() => {
    const cut: string[] = []
    let seen = 0
    // The facts clip horizontally. Vertical clipping would cut the touch
    // targets, so the header hides an entire wrapped fact with inert.
    for (const box of document.querySelectorAll<HTMLElement>("[data-slot=identity-facts]")) {
      const edge = box.getBoundingClientRect()
      for (const fact of box.querySelectorAll<HTMLElement>(
        "[class*=text-destructive], [class*=text-warning]",
      )) {
        if (fact.getClientRects().length === 0) continue
        seen += 1
        // FactLine intentionally cuts the leading separator and its 16px
        // gutter. Measure the words, including the end of a long warning.
        const words = fact.matches("[data-slot=fact]") ? fact.lastElementChild! : fact
        const at = words.getBoundingClientRect()
        if (
          fact.closest("[inert]") ||
          getComputedStyle(fact).visibility !== "visible" ||
          at.top >= edge.bottom - 1 ||
          at.left < edge.left - 0.5 ||
          at.right > edge.right + 0.5
        )
          cut.push(fact.textContent?.trim() ?? "")
      }
    }
    return { seen, cut }
  })

for (const [path, mock] of TONED_LINES) {
  test(`${path}'s identity line on a phone cuts no warning or danger fact`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mock(page)
    await page.goto(path)
    await expect(page.locator("[data-layout=project]").first()).toBeVisible()
    await page.waitForLoadState("networkidle")
    const { seen, cut } = await clippedToneFacts(page)
    // The fixture does put one on the line, or the check proves nothing.
    expect(seen, `no warning or danger fact on ${path}'s line`).toBeGreaterThan(0)
    expect(cut).toEqual([])
  })
}

/**
 * The type a field is set in on a touch phone: 16px, or iOS zooms the page in
 * when the field takes focus and leaves it zoomed. `Input`, `Textarea`, the
 * select's trigger and `SearchInput` carry the size on a `pointer-coarse`
 * variant a caller's class cannot undo (MOB-04), so the rule is read off the
 * fields a person types into on a phone, not off the primitives.
 */
const TYPED: [path: string, mock: (page: Page) => Promise<unknown>][] = [
  ["/deploy/7/settings/general", (page) => mockProject(page, { showcase: true })],
  ["/deploy/7/settings/domains", (page) => mockProject(page, { showcase: true })],
  ["/system-users/new", (page) => mockSystemUsers(page)],
  ["/proxy/certificates", (page) => mockProxy(page, { included: true })],
  ["/databases/1/settings/resources", (page) => mockDatabases(page, LABELLED)],
  ["/login", mockSignedOut],
]

/** Nobody is signed in: the sign-in form. */
async function mockSignedOut(page: Page) {
  await page.route("**/api/v1/**", (route) =>
    json(route, { authenticated: false, needsTotp: false, needsEnrollment: false }),
  )
}

const FIELDS =
  "input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=range]), textarea, select, [data-slot=select-trigger]"

test.describe("on a touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  for (const [path, mock] of TYPED) {
    test(`every field on ${path} is set at 16px`, async ({ page }) => {
      await mock(page)
      await page.goto(path)
      await page.waitForLoadState("networkidle")
      const fields = page.locator(FIELDS).filter({ visible: true })
      await expect(fields.first()).toBeVisible({ timeout: 15_000 })
      const small = await fields.evaluateAll((all) =>
        all
          .filter((field) => parseFloat(getComputedStyle(field).fontSize) < 16)
          .map((field) => `${getComputedStyle(field).fontSize} ${field.outerHTML.slice(0, 120)}`),
      )
      expect(small, `fields under 16px on ${path}, which a phone zooms into`).toEqual([])
    })
  }
})

/**
 * A button is set in the product's sans whatever it says (PGB-14): the danger
 * pages' verbs looked set in mono in a capture, and only a browser can say
 * which face a button computes, so the check reads every one against a word
 * set in `font-sans`.
 */
for (const [path, mock] of [
  ["/audit", mockShell],
  ["/deploy/7/settings/danger", (page: Page) => mockProject(page, { showcase: true })],
] as const) {
  test(`every button on ${path} is set in the sans`, async ({ page }) => {
    await mock(page)
    await page.goto(path)
    await page.waitForLoadState("networkidle")
    await expect(page.locator("[data-slot=page]").first()).toBeVisible()
    const faces = await page.evaluate(() => {
      const word = document.createElement("span")
      word.className = "font-sans"
      document.body.append(word)
      const sans = getComputedStyle(word).fontFamily
      word.remove()
      const buttons = [...document.querySelectorAll<HTMLElement>("[data-slot=button]")].filter(
        (button) => button.getClientRects().length > 0,
      )
      return {
        count: buttons.length,
        off: buttons
          .filter((button) => getComputedStyle(button).fontFamily !== sans)
          .map(
            (button) => `${getComputedStyle(button).fontFamily}: ${button.outerHTML.slice(0, 100)}`,
          ),
      }
    })
    expect(faces.count, `no button on ${path}`).toBeGreaterThan(0)
    expect(faces.off, `buttons on ${path} in another face`).toEqual([])
  })
}

/**
 * A strip of filters stands clear of the list it filters (PGP-06). On a phone
 * Certificates drew its Source chips with a negative margin that pulled them
 * onto the first card; the gap is the page's 12px under a head, at least.
 */
test("the certificates' Source strip stands clear of the first card on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await page.goto("/proxy/certificates")
  // The chips, not the strip: on a phone the strip pads 8px past their line
  // for their press boxes, drawn over what is beside it (`ChipStrip`).
  const strip = page.locator("[aria-label=Source]").first().getByRole("button").first()
  const card = page.locator("[data-slot=cert-list] > li").first()
  await expect(card).toBeVisible()
  await risen(page)
  const [above, below] = [await strip.boundingBox(), await card.boundingBox()]
  expect(below!.y - (above!.y + above!.height)).toBeGreaterThanOrEqual(12)
})

/**
 * The identity line (BRIEF, 16 Nov), on every page whose fixture draws one.
 *
 *   The brand face marks the expected next step, and a destructive act is
 *   never that: Terminate, Delete and the like go behind `⋯`, in the
 *   destructive ink.
 *
 *   On a phone the line is one row, so its command is its icon, with its words
 *   kept as its accessible name and said in a tooltip; the words return from
 *   `sm` up.
 *
 *   `?` closes the line. A row above it holding only `?` pushes the header
 *   down for one key; it may share a row with a back link, nothing less.
 *
 *   The name is what the page is about, so it outranks the section heads
 *   under it: the identity rung is 16/24 at 600, one above a section head's
 *   15/22 (`text-title`).
 *
 * Text is never faded with opacity either: the three inks are the only
 * steps, and `--faint` has a floor of 4.5:1 that an opacity can take any text
 * under. What may carry an opacity with words in it is a control that cannot
 * be used (WCAG's contrast rule exempts it, and the fade is how the primitives
 * say so).
 */
const IDENTITY_LINES =
  "[data-layout=project], [data-slot=host-identity], [data-slot=project-header], [data-slot$=-identity]"

const IDENTITY_SURFACES: [path: string, mock: (page: Page) => Promise<unknown>][] = [
  ["/vms", mockVMs],
  ["/vms/incus", mockVMs],
  [`/vms/incus/${INCUS_ID}`, mockVMs],
  ["/deploy/7", (page) => mockProject(page, { showcase: true })],
  ["/deploy/7/settings/general", (page) => mockProject(page, { showcase: true })],
  [`/docker/containers/${N8N}?tab=overview`, (page) => mockContainerPage(page)],
  ["/docker/stacks/shop", (page) => mockStackDetail(page)],
  ["/processes/pm2/api", (page) => mockPM2(page)],
  ["/packages", (page) => mockPackages(page)],
  ["/packages/nginx", (page) => mockPackages(page)],
  ["/security/intrusion/jails/sshd", (page) => mockIntrusion(page)],
  ["/security/ssh", (page) => mockIntrusion(page)],
  // Every Security page opens on an identity line, the overview's included.
  ["/security", (page) => mockLogins(page)],
  ["/security/intrusion", (page) => mockIntrusion(page)],
  ["/security/logins", (page) => mockLogins(page)],
  ["/proxy", (page) => mockShowcase(page)],
  ["/proxy/certificates", (page) => mockProxy(page, { included: true })],
  ["/network/interfaces/ens3", (page) => mockNetwork(page)],
  ["/network/dns/services/dns-fixture", (page) => mockDNSServicePage(page)],
  ["/github/northwind/api?account=1", (page) => mockGitHubRepo(page)],
  ["/github", (page) => mockGitHubPage(page)],
]

const DESTRUCTIVE = /^(terminate|kill|delete|drop|remove|stop|uninstall|revoke|reset)\b/i

function readIdentity(page: Page, lines: string) {
  return page.evaluate(
    ({ lines, destructive }) => {
      const shown = (el: Element) => el.getClientRects().length > 0
      const named = (el: Element) =>
        (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ")
      // The width the words inside a control take on screen; an icon is not a word.
      const wordWidth = (el: Element) => {
        let width = 0
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        for (let node = walk.nextNode(); node; node = walk.nextNode()) {
          if (!node.textContent?.trim() || node.parentElement?.closest("svg, .sr-only")) continue
          const range = document.createRange()
          range.selectNodeContents(node)
          for (const rect of range.getClientRects()) width += rect.width
        }
        return width
      }
      const pattern = new RegExp(destructive, "i")
      const found = [...document.querySelectorAll<HTMLElement>(lines)].filter(
        (line) => shown(line) && !line.parentElement?.closest(lines),
      )
      const heads = [...document.querySelectorAll<HTMLElement>("[data-slot=page] h2")].filter(
        (head) => shown(head) && !head.closest(".sr-only, [role=dialog]"),
      )
      const size = (el: Element) => parseFloat(getComputedStyle(el).fontSize)
      const weight = (el: Element) => Number(getComputedStyle(el).fontWeight)
      const report = found.map((line) => {
        const verbs = [
          ...line.querySelectorAll<HTMLElement>("button[data-size], a[data-size]"),
        ].filter(shown)
        const name = [...line.querySelectorAll<HTMLElement>("p")].find(
          (p) => shown(p) && weight(p) >= 600,
        )
        // `?` above the line: the box it stands in, up to the one that holds
        // the line too, has nothing else to read or press.
        const lonely = [...document.querySelectorAll<HTMLElement>("button[aria-label$=shortcuts]")]
          .filter((help) => shown(help) && !line.contains(help))
          .filter(
            (help) => help.getBoundingClientRect().bottom <= line.getBoundingClientRect().top + 1,
          )
          .filter((help) => {
            let row: HTMLElement = help
            while (row.parentElement && !row.parentElement.contains(line)) row = row.parentElement
            const others = [...row.querySelectorAll("a, button, [role=button]")].filter(
              (el) => el !== help && shown(el),
            )
            const words = (row.innerText ?? "").replace("?", "").trim()
            return others.length === 0 && words === ""
          })
        return {
          slot: line.dataset.slot ?? "",
          brandDestructive: verbs
            .filter((verb) => verb.dataset.variant === "default" && pattern.test(named(verb)))
            .map(named),
          wordy: verbs
            .filter((verb) => wordWidth(verb) > 0.5)
            .map((verb) => named(verb) || verb.outerHTML.slice(0, 100)),
          unnamed: verbs
            .filter((verb) => named(verb) === "")
            .map((verb) => verb.outerHTML.slice(0, 100)),
          name: name ? { text: named(name), size: size(name), weight: weight(name) } : null,
          outranked: name
            ? heads
                .filter(
                  (head) =>
                    size(head) > size(name) ||
                    (size(head) === size(name) && weight(head) >= weight(name)),
                )
                .map((head) => `${named(head)} ${size(head)}px ${weight(head)}`)
            : [],
          lonelyHelp: lonely.length,
        }
      })
      return report
    },
    { lines, destructive: DESTRUCTIVE.source },
  )
}

/** Elements whose words are faded with opacity at rest, but for a control that cannot be used. */
function fadedText(page: Page) {
  return page.evaluate(() => {
    const out: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      const opacity = Number(getComputedStyle(el).opacity)
      if (!(opacity > 0 && opacity < 1) || el.getClientRects().length === 0) continue
      if (!(el.innerText ?? "").trim()) continue
      if (el.closest(":disabled, [aria-disabled=true], [data-disabled]")) continue
      // A block on its way in (`animate-rise`) is mid-fade, which is motion, not an ink.
      if (el.getAnimations().some((pass) => pass.playState === "running")) continue
      out.push(`${opacity} ${el.outerHTML.slice(0, 140)}`)
    }
    return out
  })
}

for (const [label, viewport] of [
  ["", { width: 1440, height: 900 }],
  [" on a phone", { width: 390, height: 844 }],
] as const) {
  test.describe(`identity lines${label}`, () => {
    test.use({ viewport, hasTouch: label !== "", isMobile: label !== "" })

    for (const [path, mock] of IDENTITY_SURFACES) {
      test(`${path} keeps the identity line's rules${label}`, async ({ page }) => {
        await mock(page)
        await page.goto(path)
        await expect(page.locator(IDENTITY_LINES).first()).toBeVisible({ timeout: 15_000 })
        await page.waitForLoadState("networkidle")
        await risen(page)
        const lines = await readIdentity(page, IDENTITY_LINES)
        expect(lines.length, `no identity line on ${path}`).toBeGreaterThan(0)
        for (const line of lines) {
          const where = `${path} (${line.slot})`
          expect(line.brandDestructive, `a destructive verb in the brand face on ${where}`).toEqual(
            [],
          )
          expect(line.unnamed, `a verb with no name on ${where}`).toEqual([])
          if (label) expect(line.wordy, `a command showing words on ${where} at 390`).toEqual([])
          expect(line.lonelyHelp, `a row holding only ? above ${where}`).toBe(0)
          expect(line.name, `no identity name on ${where}`).not.toBeNull()
          expect(line.outranked, `section heads at or above the name on ${where}`).toEqual([])
        }
        expect(await fadedText(page), `words faded with opacity on ${path}`).toEqual([])
      })
    }
  })
}

/**
 * The same on the shell's pages and the deployment pages, where a row's quiet
 * words live. `FADED_TODAY` is what still fades, with the finding that holds
 * it (FND-07, which the `ink-opacity` lint closes): an entry must still fade,
 * so the list is taken down as the fixes land, and every other page must not.
 */
const FADED_TODAY: Record<string, string> = {}

test("no page fades its words with opacity", async ({ page }) => {
  test.setTimeout((SURFACES.length + PROJECT_SURFACES.length) * 10_000)
  const fading: Record<string, string[]> = {}
  for (const [paths, mock] of [
    [SURFACES, mockShell],
    [PROJECT_SURFACES, (page: Page) => mockProject(page, { showcase: true })],
  ] as const) {
    await mock(page)
    for (const path of paths) {
      await page.goto(path)
      await page.waitForLoadState("networkidle")
      await expect(page.locator("[data-slot=page]").first()).toBeVisible({ timeout: 15_000 })
      await risen(page)
      const faded = await fadedText(page)
      if (faded.length > 0) fading[path] = faded
    }
    await page.unrouteAll({ behavior: "ignoreErrors" })
  }
  const fresh = Object.fromEntries(Object.entries(fading).filter(([path]) => !FADED_TODAY[path]))
  expect(fresh, "words faded with opacity").toEqual({})
  const clean = Object.keys(FADED_TODAY).filter((path) => !fading[path])
  expect(clean, "clean now: take these out of FADED_TODAY").toEqual([])
})

// D9: a detail owns the sheet. Its views share the body, without a copy of the parent list.
const FULL_WIDTH_DETAILS: typeof IDENTITY_SURFACES = [
  ["/processes/pm2/api", (page) => mockPM2(page)],
  ["/packages/nginx", (page) => mockPackages(page)],
  ["/network/interfaces/ens3", (page) => mockNetwork(page)],
  ["/proxy/certificates/app.example.com", (page) => mockProxy(page, { included: true })],
]
for (const [path, mock] of FULL_WIDTH_DETAILS) {
  test(`${path} gives the item the full width`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mock(page)
    await page.goto(path)
    await page.waitForLoadState("networkidle")
    const detail = page.locator("[data-detail-scroll]")
    await expect(detail).toBeVisible()
    await expect(page.locator("[data-slot=page] nav.w-rail")).toHaveCount(0)
    const unused = await detail.evaluate((el) => {
      const sheet = el.closest<HTMLElement>("[data-slot=page]")!
      const style = getComputedStyle(sheet)
      return (
        sheet.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight) -
        // Its scrollbar stands in the page's gutter, not in the reading's width.
        el.clientWidth
      )
    })
    expect(Math.abs(unused)).toBeLessThanOrEqual(1)
    const views = detail.locator("[data-page-views=list]")
    await expect(views.locator("[data-slot=page-view-list]")).toBeVisible()
    const alignment = await views.evaluate((root) => {
      const list = root.querySelector("[data-slot=page-view-list]")!.getBoundingClientRect()
      const pane = root
        .querySelector(':scope > [role="tabpanel"][data-state="active"]')!
        .getBoundingClientRect()
      const frame = root.getBoundingClientRect()
      return [
        list.left - frame.left,
        list.width - 176,
        pane.left - list.right - 24,
        pane.right - frame.right,
      ]
    })
    for (const delta of alignment) expect(Math.abs(delta)).toBeLessThanOrEqual(1)
  })
}

/**
 * A page has its final shape while it loads (D11): a strip of views is drawn
 * before its reading lands, and a list's rows are ghosts at the row's own box
 * (`ChoiceListSkeleton`). The layout-shift budget above lets a page
 * move by a fiftieth of the window; this is the stricter rule for the two
 * things the operator watches, read as places, not only as heights. On
 * `/proxy` a band once kept its height and moved 93px, because the block over
 * it grew when its reading landed.
 *
 * The page's reads are held (the shell's are not, so the frame is drawn)
 * until the loading page has been measured, then let go at once. `hold`
 * narrows them where the page waits on one read before it draws its body.
 *
 * `today` names what a page still does wrong, at both widths or at one: the
 * test is expected to fail until the fix lands, and then fails until the line
 * is taken out. Nothing fails today. Until 0.9.22 four pages did (#660): on a
 * phone the drains' and secret stores' ghosts were one line where their rows
 * carry a second band (`band` on `ChoiceListSkeleton`), and the drains',
 * stores' and channels' pictures waited 15px short on a phone, their hub
 * without its line of detail (`loadingLines` on the hub); and `/proxy/ports`
 * waited without its picture, list head and toolbar, which landed over the
 * list and moved it 350px down. (`/proxy` was here until 0.9.1: its band moved
 * 12px at a desk and 13px on a phone, because a grey block of another height
 * stood in for the route picture, which now waits as itself.)
 */
type Holding = {
  path: string
  mock: (page: Page) => Promise<unknown>
  /** What is read off the page: the strip of views, or the first row (a ghost standing for one). */
  part: "views" | "row"
  hold?: RegExp
  /** What still fails, at both widths or at one. */
  today?: string | { desk?: string; phone?: string }
}

const SHELL_READS =
  /^\/(auth\/session|system\/(host|metrics)|assistant|network\/changes\/current|files\/places|dashboard\/update|updates\/self)$/

/** Docker's reads but the engine's answer, which the section waits on before it draws. */
const DOCKER_READS = /^\/docker\/(?!ping)/

const HOLDING: Holding[] = [
  { path: "/docker", mock: (page) => mockDockerHost(page), part: "row", hold: DOCKER_READS },
  {
    path: "/docker/containers",
    mock: (page) => mockDockerHost(page),
    part: "row",
    hold: DOCKER_READS,
  },
  { path: "/docker/stacks", mock: (page) => mockStacks(page), part: "row", hold: DOCKER_READS },
  { path: "/docker/volumes", mock: (page) => mockVolumes(page), part: "row", hold: DOCKER_READS },
  // Its band went with `BarReading` (#722); the views stand under the line.
  { path: "/packages", mock: (page) => mockPackages(page), part: "views" },
  {
    // Its first block is the sites' cards since 0.9.22 (the band is gone): the
    // ghosts stand where the cards land, and stay there while the upstream
    // check and the hour reach the cards after the sites do.
    path: "/proxy",
    mock: (page) => mockProxyOverview(page),
    part: "row",
    hold: /^\/(proxy\/(vhosts|streams|alerts|upstreams|traffic)|certificates\/|ports)/,
  },
  { path: "/deploy/drains", mock: (page) => mockSections(page), part: "row" },
  { path: "/deploy/secret-stores", mock: (page) => mockSections(page), part: "row" },
  {
    path: "/deploy/notifications",
    mock: (page) => mockProject(page, { showcase: true }),
    part: "row",
  },
  { path: "/proxy/ports", mock: (page) => mockProxy(page, { included: true }), part: "row" },
]

/** Open the page with its reads held until the loading layout has been measured. */
async function openHeldPage(page: Page, pagePath: string, hold?: RegExp) {
  let release: () => void = () => {}
  const gate = new Promise<void>((done) => (release = done))
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, "")
    const held = hold ? hold.test(path) : !SHELL_READS.test(path)
    if (request.method() !== "GET" || !held) return route.fallback()
    await gate
    await route.fallback().catch(() => {})
  })
  // The container list arrives over the socket before the HTTP reads finish.
  // Letting it through here can measure a rising live row in place of its ghost.
  const containers = pagePath === "/docker/containers"
  if (containers) {
    await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, async (ws) => {
      await gate
      ws.send(JSON.stringify({ type: "containers", data: DOCKER_CONTAINERS, ts: 0 }))
      ws.send(JSON.stringify({ type: "stats", data: dockerStats(), ts: 0 }))
    })
  }
  await page.goto(pagePath)
  const waiting = containers ? "[data-slot=container-ghosts] > *" : "[data-slot=page]"
  await expect(page.locator(waiting).first()).toBeVisible()
  return release
}

/** Where the strip of views, or the first row or the ghost standing for it, is on the page. */
const placeOf = (page: Page, part: Holding["part"]) =>
  page.evaluate((part) => {
    const selector =
      part === "views"
        ? "[data-slot=page-view-controls]"
        : // A list of cards, or the Containers, Stacks or Volumes list's rows and their ghosts.
          "[data-slot=choice-list-skeleton] > li, [data-slot=choice-row], [data-slot=container-ghosts] > *, [data-slot=container-list] [data-workspace-item], [data-slot=stack-ghosts] > *, [data-slot=stack-list] [data-workspace-item], [data-slot=volume-ghosts] > *, [data-slot=volume-list] [data-workspace-item]"
    const el = [...document.querySelectorAll(selector)].find(
      (node) => node.getClientRects().length > 0,
    )
    if (!el) return null
    const box = el.getBoundingClientRect()
    return { top: Math.round(box.top + scrollY), height: Math.round(box.height) }
  }, part)

/**
 * A tablet's width with the sidebar in a drawer, for the pages whose identity
 * line held more facts than one line there takes: Docker's version, driver
 * and image count land after the list, and wrapped the line under the reader
 * until the Docker line became one line that leaves facts off from the end.
 */
const TABLET_HOLDING = new Set([
  "/docker",
  "/docker/containers",
  "/docker/stacks",
  "/docker/volumes",
])

for (const [label, viewport] of [
  ["", { width: 1280, height: 800 }],
  [" on a phone", { width: 390, height: 844 }],
  [" at 820px with the sidebar in a drawer", { width: 820, height: 1000 }],
] as const) {
  const tablet = viewport.width === 820
  for (const { path, mock, part, hold, today } of HOLDING) {
    if (tablet && !TABLET_HOLDING.has(path)) continue
    test(`${path}'s first ${part} stands where it lands${label}`, async ({ page }) => {
      const failing =
        typeof today === "string" ? today : viewport.width < 640 ? today?.phone : today?.desk
      test.fail(Boolean(failing), failing)
      await page.setViewportSize(viewport)
      await mock(page)
      const release = await openHeldPage(page, path, hold)
      if (tablet) {
        await expect(page.locator("[data-slot=sidebar-container]")).toBeHidden()
        await expect(page.getByRole("button", { name: "Toggle the sidebar" })).toBeVisible()
      }
      await risen(page)
      const loading = await placeOf(page, part)
      expect(loading, `${path} draws no ${part} while it loads`).not.toBeNull()
      release()
      await expect(page.locator("[data-slot=choice-list-skeleton]")).toHaveCount(0)
      await expect(page.locator("[data-slot=container-ghosts]")).toHaveCount(0)
      await expect(page.locator("[data-slot=stack-ghosts]")).toHaveCount(0)
      await expect(page.locator("[data-slot=volume-ghosts]")).toHaveCount(0)
      await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined)
      await risen(page)
      expect(await placeOf(page, part), `${path}'s ${part} moved as its reads landed`).toEqual(
        loading,
      )
    })
  }
}

/**
 * At a tablet's width with the sidebar in a drawer, the Containers toolbar's
 * first line is as wide as the column can take: the search, the count, the
 * List / By project toggle and Live. Drawn only once the list had landed (the
 * toggle) or a key had narrowed it (the count), they wrapped the line and
 * moved the list down under the reader, so their room is held from the first
 * paint. Measured from the sheet's top, now the identity line over the
 * toolbar holds still too (one line, `DockerIdentity`).
 */
test("/docker/containers's toolbar and first row hold still at 820px, as the list lands and as a search narrows it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 1000 })
  await mockDockerHost(page)
  const release = await openHeldPage(page, "/docker/containers", DOCKER_READS)
  await risen(page)
  await expect(page.locator("[data-slot=sidebar-container]")).toBeHidden()
  await expect(page.getByRole("button", { name: "Toggle the sidebar" })).toBeVisible()
  const toolbar = page.locator("[data-slot=list-toolbar]")
  const height = () => toolbar.evaluate((el) => Math.round(el.getBoundingClientRect().height))
  // The first row (or the ghost standing for it), from the sheet's top.
  const sheet = page.locator("[data-slot=page]").first()
  const below = async () => {
    const row = await placeOf(page, "row")
    const top = await sheet.evaluate((el) => Math.round(el.getBoundingClientRect().top + scrollY))
    return row && { offset: row.top - top, height: row.height }
  }
  const loading = { toolbar: await height(), row: await below() }
  expect(loading.row, "/docker/containers draws no row while it loads").not.toBeNull()
  release()
  await expect(page.locator("[data-slot=container-ghosts]")).toHaveCount(0)
  await expect(page.getByRole("radio", { name: "By project" })).toBeEnabled()
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined)
  await risen(page)
  expect({ toolbar: await height(), row: await below() }).toEqual(loading)
  // The identity line is one line here: the facts with no room are past its
  // foot and left off for the keyboard and a screen reader too, and only those.
  const facts = await page
    .locator("[data-one-line]")
    .first()
    .evaluate((line) => {
      const foot = line.getBoundingClientRect().bottom
      return [...line.querySelectorAll<HTMLElement>("[data-slot=fact]")]
        .filter((fact) => fact.getClientRects().length > 0)
        .map((fact) => ({ inert: fact.inert, past: fact.getBoundingClientRect().top >= foot }))
    })
  expect(facts.some((fact) => fact.inert)).toBe(true)
  expect(facts.every((fact) => fact.inert === fact.past)).toBe(true)
  await page.getByPlaceholder("Name, image or project").fill("shop")
  await expect(toolbar).toContainText(/\d+ of \d+ shown/)
  expect(await height(), "the toolbar grew a line as the search narrowed the list").toBe(
    loading.toolbar,
  )
})

/**
 * A page held to the window is one surface: its ground runs to the window's
 * edges and hairlines part its panes, so no box stands along an edge
 * (`window-frame.ts` says what is measured). A pane of a reading page keeps
 * the page's gutter.
 *
 * Each page is opened with a fixture that draws it loaded, since an empty one
 * may draw no workbench at all, and is measured only once an element it draws
 * when its reads have landed is on screen: no bone and nothing busy is also
 * true of an error, and of a page whose editor is still loading. A new page
 * held to the window (`Page fill="workspace"`) joins the list with that
 * element.
 */
async function mockBoard(page: Page) {
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (path === "/auth/session") return json(route, user)
    if (path === "/boards/1")
      return json(route, {
        id: 1,
        name: "Rollout",
        revision: 1,
        scene: { elements: [], appState: {}, files: {} },
        fileIds: [],
        createdAt: now,
        updatedAt: now,
      })
    if (path === "/boards/library") return json(route, { libraryItems: [], revision: 0 })
    if (path === "/databases/fleet") return json(route, { connections: [] })
    return json(route, [])
  })
}
/** The Files fixture, with a trash that is empty and says so. */
async function mockTrash(page: Page) {
  await mockContextFiles(page)
  await page.route("**/api/v1/files/trash", (route) =>
    json(route, { items: [], bytes: 0, partial: false, keepDays: 30 }),
  )
}
/** The Files fixture, with the file the editor opens read as a file. */
async function mockEditorFile(page: Page) {
  await mockContextFiles(page)
  await page.route("**/api/v1/files/read**", (route) =>
    json(route, {
      path: "/srv/fixture/compose.yaml",
      content: "services:\n  shop:\n    image: nginx:1.27\n",
      size: 40,
      language: "yaml",
      binary: false,
      modeOctal: "0644",
    }),
  )
}

/**
 * The database fixture with each workbench's own reads answered, where the
 * fixture answers them with nothing: a PostgreSQL schema with two tables and
 * the key between them, a Redis keyspace with its command reference, and a
 * MongoDB database with a collection. Without them the Redis and MongoDB
 * pages drew their error state, and the diagram an empty schema.
 */
async function mockLoadedDatabases(page: Page) {
  await mockDatabases(page)
  const column = (name: string, over: Record<string, unknown> = {}) => ({
    name,
    type: "bigint",
    nullable: false,
    primaryKey: false,
    ...over,
  })
  const ordersColumns = [
    column("id", { primaryKey: true }),
    column("customer_id", { foreignKey: "customers", foreignKeyId: "public.customers" }),
  ]
  const graph = {
    schema: "public",
    tables: [
      {
        id: "public.orders",
        schema: "public",
        name: "orders",
        type: "table",
        rows: 2,
        columns: ordersColumns,
      },
      {
        id: "public.customers",
        schema: "public",
        name: "customers",
        type: "table",
        rows: 1,
        columns: [column("id", { primaryKey: true })],
      },
    ],
    edges: [
      {
        name: "orders_customer_id_fkey",
        from: "public.orders",
        to: "public.customers",
        fromSchema: "public",
        fromTable: "orders",
        fromColumn: "customer_id",
        toSchema: "public",
        toTable: "customers",
        toColumn: "id",
        onDelete: "CASCADE",
        cardinality: "many-to-one",
      },
    ],
    truncated: false,
    total: 2,
    limit: 120,
  }
  await page.route("**/api/v1/databases/1/**", async (route) => {
    const url = new URL(route.request().url())
    const rest = url.pathname.replace(/^\/api\/v1\/databases\/1/, "")
    if (rest === "/catalog")
      return json(route, {
        schema: "public",
        defaultSchema: "public",
        schemas: [{ name: "public", default: true, tables: 2 }],
        objects: {
          tables: [
            { kind: "table", schema: "public", name: "customers", estimatedRows: 1 },
            { kind: "table", schema: "public", name: "orders", estimatedRows: 2 },
          ],
          views: [],
          materializedViews: [],
        },
        truncated: [],
        limit: 5000,
      })
    if (rest === "/table")
      return json(route, {
        schema: "public",
        name: url.searchParams.get("table") ?? "orders",
        type: "table",
        owner: "app",
        columns: [
          { name: "id", type: "bigint", nullable: false, position: 1 },
          { name: "customer_id", type: "bigint", nullable: false, position: 2 },
        ],
        primaryKey: ["id"],
        indexes: [],
        foreignKeys: [],
      })
    if (rest === "/browse")
      return json(route, {
        columns: ["id", "customer_id"],
        types: ["INT8", "INT8"],
        kinds: ["integer", "integer"],
        rows: [
          ["1", "7"],
          ["2", "7"],
        ],
        rowCount: 2,
        rowsAffected: 0,
        duration: "1ms",
        truncated: false,
        statement: 'SELECT * FROM "public"."orders" ORDER BY "id" ASC LIMIT $1 OFFSET $2',
        primaryKey: ["id"],
        estimatedRows: 2,
        sort: [{ column: "id", desc: false }],
        limit: 100,
        offset: 0,
      })
    if (rest === "/graph") return json(route, graph)
    return route.fallback()
  })
  await page.route("**/api/v1/databases/4/**", async (route) => {
    const rest = new URL(route.request().url()).pathname.replace(/^\/api\/v1\/databases\/4/, "")
    if (rest === "/redis/server")
      return json(route, {
        flavor: "redis",
        version: "7.4.1",
        redisVersion: "7.4.1",
        mode: "standalone",
        features: { databases: true, scanType: true, commandDocs: true },
        modules: [],
        role: "primary",
        db: 0,
        databases: 16,
        uptimeSeconds: 86_400,
        sampledAtMs: Date.now(),
        keyspace: [{ db: 0, keys: 2, expires: 0, avgTtlMs: 0 }],
        memory: { used: 8_000_000, rss: 12_000_000, peak: 9_000_000, max: 0, policy: "noeviction" },
        replication: { role: "primary", offset: 0, replicas: [] },
        sections: [],
      })
    if (rest === "/keys/tree")
      return json(route, {
        db: 0,
        delimiter: ":",
        prefix: "",
        folders: [
          {
            name: "session",
            prefix: "session:",
            pattern: "session:*",
            count: 1,
            keyCount: 1,
            folders: 0,
            types: { hash: 1 },
          },
        ],
        keys: [{ key: "greeting", type: "string", ttl: -1, size: 5 }],
        keyCount: 1,
        count: 2,
        types: { string: 1, hash: 1 },
        scanned: 2,
        cursor: "0",
        complete: true,
        total: 2,
        elapsedMs: 2,
      })
    if (rest === "/redis/commands")
      return json(route, {
        flavor: "redis",
        version: "7.4.1",
        documented: true,
        commands: [
          {
            name: "GET",
            group: "string",
            summary: "Returns the string value of a key.",
            syntax: "key",
            since: "1.0.0",
            arity: 2,
            flags: [],
            categories: [],
            class: "read",
            admin: false,
          },
        ],
      })
    return route.fallback()
  })
  await page.route("**/api/v1/databases/5/**", async (route) => {
    const rest = new URL(route.request().url()).pathname.replace(/^\/api\/v1\/databases\/5/, "")
    if (rest === "/mongo/databases")
      return json(route, {
        databases: [
          {
            name: "app_main",
            collections: 1,
            views: 0,
            objects: 2,
            avgObjSize: 100,
            dataSize: 200,
            storageSize: 4096,
            indexes: 1,
            indexSize: 4096,
            sizeOnDisk: 8192,
            empty: false,
            statsKnown: true,
          },
        ],
      })
    if (rest === "/mongo/collections")
      return json(route, {
        database: "app_main",
        collections: [
          {
            name: "orders",
            type: "collection",
            system: false,
            readOnly: false,
            statsKnown: true,
            count: 2,
            size: 200,
            avgObjSize: 100,
            storageSize: 4096,
            indexCount: 1,
            indexSize: 4096,
            capped: false,
            clustered: false,
          },
        ],
        statsTruncated: false,
      })
    return route.fallback()
  })
}

type HeldToTheWindow = [
  path: string,
  mock: (page: Page) => Promise<unknown>,
  /** What the page draws once its reads have landed, and not before or instead. */
  ready: (page: Page) => Locator,
]
const flowNode = (page: Page) => page.locator(".react-flow__node").first()
const editor = (page: Page) => page.locator(".monaco-editor").first()
const HELD_TO_THE_WINDOW: HeldToTheWindow[] = [
  ["/map", (page) => mockServerMap(page), flowNode],
  ["/databases/map", (page) => mockFleet(page), flowNode],
  [
    "/terminal",
    (page) => mockWorkbench(page),
    (page) => page.locator("[data-terminal-renderer]:visible"),
  ],
  [
    "/files?path=%2Fsrv%2Ffixture",
    (page) => mockContextFiles(page),
    (page) => page.getByRole("row").filter({ hasText: "compose.yaml" }),
  ],
  [
    "/files/editor?path=%2Fsrv%2Ffixture%2Fcompose.yaml",
    mockEditorFile,
    (page) => editor(page).filter({ hasText: "image: nginx:1.27" }),
  ],
  ["/files/trash", mockTrash, (page) => page.getByText("The Trash is empty")],
  [
    "/git?repo=%2Fsrv%2Fjust-dashboard",
    (page) => mockPanel(page),
    (page) => page.locator("[data-slot=changes-panel]").getByText("history-panel.tsx"),
  ],
  ["/excalidraw/1", mockBoard, (page) => page.getByLabel("Rollout drawing canvas")],
  [
    "/network/tools?tool=ping&target=192.0.2.9",
    (page) => mockNetwork(page),
    (page) => page.getByRole("heading", { name: "Ping", exact: true }),
  ],
  [
    `/logs?source=${encodeURIComponent(PG)}`,
    (page) => mockLensLogs(page),
    (page) => page.locator("[data-slot=host-identity]").getByText("postgresql-16-main.log"),
  ],
  [
    `/remote-desktop/${OFFICE}`,
    (page) => mockRemoteDesktop(page),
    // The computer's session as read; the screen itself waits on guacd's
    // socket, which this fixture does not open.
    (page) => page.getByRole("complementary", { name: "Session" }).getByText("office-pc"),
  ],
  [
    "/deploy/7/logs",
    (page) => mockProject(page, { showcase: true }),
    (page) => page.locator("[data-slot=request-list-end]"),
  ],
  // The proxy overview's Logs pane, as tall as the window at the page's foot (0.9.22).
  [
    "/proxy",
    (page) => mockProxyOverview(page),
    (page) => page.getByRole("region", { name: "Logs" }).locator("[data-slot=request-origin]"),
  ],
  [
    "/proxy?tab=errors",
    (page) => mockProxyOverview(page),
    (page) => page.getByRole("region", { name: "Logs" }).locator("[data-slot=finding-list] > li"),
  ],
  // Embedded tools share the active pane and keep the sheet as the outer frame.
  [
    `/docker/containers/${N8N}?tab=logs`,
    (page) => mockContainerPage(page),
    (page) => page.getByRole("tab", { name: /^Events/ }),
  ],
  [
    `/docker/containers/${N8N}?tab=mounts`,
    async (page) => {
      await mockContainerPage(page)
      await mockContainerStorage(page)
    },
    (page) => page.locator("[data-file-listing]"),
  ],
  [
    `/docker/containers/${N8N}?tab=configure`,
    (page) => mockContainerPage(page),
    (page) => page.getByRole("heading", { name: "Compose", exact: true }),
  ],
  [
    `/docker/containers/${N8N}?tab=shell`,
    (page) => mockContainerPage(page),
    (page) => page.locator(".xterm-scrollable-element"),
  ],
  // A stack shares the same frame.
  [
    "/docker/stacks/shop?tab=logs",
    (page) => mockStackDetail(page),
    (page) => page.getByRole("tab", { name: /^Events/ }),
  ],
  [
    "/docker/stacks/shop?tab=files",
    (page) => mockStackDetail(page),
    (page) => page.locator("[data-file-listing]"),
  ],
  ["/docker/stacks/shop?tab=compose", (page) => mockStackDetail(page), editor],
  // Network membership also fills the active pane.
  [
    "/docker/networks/shop_backend?tab=members",
    (page) => mockNetworkPage(page),
    (page) => page.locator("[data-slot=member-row]").getByText("shop-db-1"),
  ],
  // Over nothing too: the empty state is the pane's, with no box of its own.
  [
    "/docker/networks/old-staging?tab=members",
    (page) => mockNetworkPage(page),
    (page) => page.locator("[data-slot=network-members]").getByText("Nothing attached"),
  ],
  [
    "/docker/networks/shop_backend?tab=configuration",
    (page) => mockNetworkPage(page),
    (page) => page.locator("[data-slot=settings-column]").getByText("Subnet", { exact: true }),
  ],
  [
    "/docker/networks/shop_backend?tab=inspect",
    (page) => mockNetworkPage(page),
    (page) => page.locator("[data-slot=docker-inspect]"),
  ],
  // And a volume's, as a container's do.
  [
    "/docker/volumes/shop_uploads?tab=files",
    async (page) => {
      await mockVolumes(page, { volumes: FILE_VOLUMES })
      await mockJobs(page)
      await mockVolumeFiles(page)
    },
    (page) => page.locator("[data-file-listing]"),
  ],
  [
    "/docker/volumes/shop_uploads?tab=configuration",
    async (page) => {
      await mockVolumes(page)
      await mockJobs(page)
    },
    (page) => page.getByRole("heading", { name: "Compose", exact: true }),
  ],
  // An image's too.
  [
    `/docker/images/${IMAGES[0].id.replace(/^sha256:/, "")}?tab=layers`,
    (page) => mockImages(page),
    (page) => page.locator("[data-slot=image-step]").getByText("adds 28.9 MB"),
  ],
  [
    `/docker/images/${IMAGES[0].id.replace(/^sha256:/, "")}?tab=configuration`,
    (page) => mockImages(page),
    (page) => page.getByRole("heading", { name: "Names", exact: true }),
  ],
  // sshd's Log: a framed pane on the gutter, held to the window, which keeps
  // the gutter's room on every side rather than run along the sheet
  // (*A page's views share one frame*, 13 Dec 2026).
  [
    "/security/ssh?tab=log",
    (page) => mockIntrusion(page),
    (page) => page.getByLabel("Log lines").getByText(/Failed password for root/),
  ],
  // A GitHub repository's Actions: its workflows beside their runs.
  [
    "/github/northwind/api?account=1&tab=actions",
    (page) => mockGitHubRepo(page),
    (page) => page.locator("[data-slot=github-runs] [data-run='9101']"),
  ],
  [
    "/databases/1/data?schema=public&table=orders",
    mockLoadedDatabases,
    (page) => page.locator("[data-slot=data-grid] [data-row='1']").first(),
  ],
  ["/databases/1/query", mockLoadedDatabases, editor],
  [
    "/databases/1/schema?schema=public&table=orders",
    mockLoadedDatabases,
    (page) => page.locator("[data-slot=columns-table]").getByText("customer_id"),
  ],
  [
    "/databases/1/diagram?schema=public",
    mockLoadedDatabases,
    (page) => page.locator('.react-flow__node[data-id="public.orders"]'),
  ],
  [
    "/databases/1/logs?view=queries",
    mockLoadedDatabases,
    (page) => page.getByText("No slow statements in the last 24h"),
  ],
  [
    "/databases/4/data",
    mockLoadedDatabases,
    (page) => page.locator("[data-slot=redis-key-rail]").getByText("greeting"),
  ],
  [
    "/databases/4/query",
    mockLoadedDatabases,
    (page) =>
      page.locator("[data-slot=redis-command-helper]").getByRole("button", { name: "string 1" }),
  ],
  [
    "/databases/5/data",
    mockLoadedDatabases,
    (page) => page.locator("[data-slot=collection-rail]").getByText("orders"),
  ],
  [
    "/databases/5/schema",
    mockLoadedDatabases,
    (page) => page.locator("[data-slot=collection-rail]").getByText("orders"),
  ],
  [
    "/github/northwind/api?account=1&tab=commits",
    (page) => mockGitHubRepo(page),
    (page) =>
      page.locator("[data-slot=github-commits]").getByText("Bill annual plans on the renewal date"),
  ],
  // A repository's Pull requests and Issues: the list beside the one read.
  [
    "/github/northwind/api?account=1&tab=pulls",
    (page) => mockGitHubRepo(page),
    (page) => page.locator("[data-slot=github-pull]").getByText("Invoices go out as"),
  ],
  [
    "/github/northwind/api?account=1&tab=issues",
    (page) => mockGitHubRepo(page),
    (page) => page.locator("[data-slot=github-issue]").getByText("for a GBP refund"),
  ],
]

for (const [path, mock, ready] of HELD_TO_THE_WINDOW) {
  test(`nothing on ${path} draws a frame along the window's edge`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mock(page)
    await page.goto(path)
    // The page with its reads landed, not its error or its loading state.
    await expect(ready(page).first()).toBeVisible({ timeout: 20_000 })
    await expect(
      page.locator("[role=alert]").filter({ hasText: "Something went wrong" }),
    ).toHaveCount(0)
    // At rest: a frame drawn only once the reads land is the one to find.
    await expect
      .poll(
        () =>
          page
            .locator("[data-slot=skeleton], [data-slot=loading-panel], [aria-busy=true]")
            .filter({ visible: true })
            .count(),
        { timeout: 10_000 },
      )
      .toBe(0)
    await page.waitForLoadState("networkidle", { timeout: 2_500 }).catch(() => undefined)
    await risen(page)
    expect(await boxesAlongTheWindow(page), path).toEqual([])
  })
}
