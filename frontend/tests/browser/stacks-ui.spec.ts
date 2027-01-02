import { expect, test, type Page } from "@playwright/test"
import {
  CONTAINERS,
  EVENTS,
  NOW as fixtureTime,
  STACKS,
  STATS,
  mockStacks,
  user,
} from "./stacks-fixture"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import { risen } from "./risen"
import { expectInventoryFacts, expectInventoryFilters } from "./docker-inventory"
import { duringRefresh } from "./instant-fixture"

/**
 * The Stacks page as the list it is since 9 Dec 2026, drawn as the
 * Containers page is: no band over it and no frame round it, its heading held
 * to the top of the sheet, each stack named with whose it is, and stacks
 * chosen and deployed, restarted or stopped together. The host is
 * `stacks-fixture`'s: six compose projects, a deployment's and the
 * dashboard's own.
 */

const rows = (page: Page) => page.locator("[role=row][data-workspace-item]")
const row = (page: Page, stack: string) =>
  page.locator(`[role=row][data-workspace-item="stack:${stack}"]`)
const narrowRows = (page: Page) => page.locator("li[data-workspace-item]")
const bar = (page: Page) => page.getByRole("region", { name: "Chosen stacks" })
const toasts = (page: Page) => page.locator("[data-sonner-toast]")

/** Opens the page and waits for the stacks to land, past the layout's own Docker check. */
async function open(page: Page, width = 1440) {
  await page.setViewportSize({ width, height: 900 })
  await page.goto("/docker/stacks")
  const landed = width >= 1280 ? rows(page) : narrowRows(page)
  await expect(landed.first()).toBeVisible({ timeout: 20_000 })
}

/** A press that leaves the page loads the next route's code first. */
const NAVIGATION = { timeout: 15_000 }

async function readOnly(page: Page) {
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...user,
        capabilities: ["read"],
        user: { ...user.user, role: "readonly" },
      }),
    }),
  )
}

test.describe("narrow stack inventory", () => {
  test.use({ viewport: { width: 320, height: 760 }, hasTouch: true })
  test("the facts use the whole row and both filters are within reach", async ({ page }) => {
    await mockStacks(page)
    await page.goto("/docker/stacks")
    const items = page.locator("[data-slot=stack-list] [data-workspace-item]")
    await expect(items).toHaveCount(8)
    await expectInventoryFacts(items)
    await expectInventoryFilters(items, "All stacks", "Kind: every stack", "Not deployed", 1)
  })
})

test("the page is the list: no band over it, no frame round it", async ({ page }) => {
  await mockStacks(page)
  await open(page)

  await expect(rows(page)).toHaveCount(8)
  await expect(page.locator("[data-slot=bar-reading]")).toHaveCount(0)
  await expect(page.locator("[data-slot=stack-band]")).toHaveCount(0)
  await expect(page.locator("[data-slot=panel][data-framed]")).toHaveCount(0)
  await expect(page.getByRole("table", { name: "Stacks" })).toBeVisible()
  for (const name of ["Stack", "State", "Services", "CPU", "Memory"]) {
    await expect(page.getByRole("columnheader", { name, exact: true })).toBeVisible()
  }
  // Below 2xl there is no room for Network and Ports.
  await expect(page.getByRole("columnheader", { name: "Ports" })).toBeHidden()

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("Docker 29.8.0")
  await expect(identity).toContainText("2 stacks failing")
  await expect(identity).toContainText("6 of 8 stacks running")
  // A leftover container is not one of the services the files declare.
  await expect(identity).toContainText("14 of 19 services up")
  await expect(identity.getByRole("button", { name: "Create stack" })).toBeVisible()

  // Failing first, then running, stopped and never deployed, each by what
  // the row calls it: the deployment by its project, shop-stack.
  const order = () =>
    rows(page).evaluateAll((all) => all.map((each) => each.getAttribute("data-workspace-item")))
  await expect
    .poll(order)
    .toEqual(
      [
        "monitoring",
        "n8n",
        "analytics",
        "just-dashboard",
        "shop",
        "jd-e111",
        "mailserver",
        "wiki",
      ].map((name) => `stack:${name}`),
    )
})

test("each row says how the stack is, what is wrong, and what it takes", async ({ page }) => {
  // Read the exact uptime against the same clock that stamped the container.
  await page.clock.setFixedTime(fixtureTime)
  await mockStacks(page)
  await open(page)

  const shop = row(page, "shop")
  await expect(shop).toContainText("Running")
  await expect(shop).toContainText("up 26m")
  await expect(shop).toContainText("4 of 4 up")
  // The figure is the stats feed's, which moves between reads.
  await expect(shop.locator("[data-stack-cpu]")).toContainText(/0\.5\d cores/)
  await expect(shop).toContainText("762.0 MB")
  await expect(shop).toContainText("9.3% of host")
  await expect(shop).toContainText("/srv/shop")
  await expect(shop.getByRole("img", { name: /api running/ })).toBeVisible()

  // What is wrong is named on the row: the service, and what it is doing.
  await expect(row(page, "monitoring")).toContainText("Failing")
  await expect(row(page, "monitoring")).toContainText("alertmanager killed for memory")
  await expect(row(page, "n8n")).toContainText("n8n failing its check")
  // A leftover container is counted apart from the services the file declares.
  await expect(row(page, "analytics")).toContainText("2 of 2 up · 1 orphan")
  await expect(row(page, "mailserver")).toContainText("stopped 2 days ago")
  await expect(row(page, "wiki")).toContainText("never deployed")
  await expect(row(page, "wiki")).toContainText("2 services defined")
  // A stack with nothing running has no figures to give.
  await expect(row(page, "mailserver").locator("[data-stack-memory]")).toHaveText("—")

  await shop.getByRole("button", { name: "shop", exact: true }).click()
  await expect(page).toHaveURL(/\/docker\/stacks\/shop$/, NAVIGATION)
})

test("a deployment's stack is named by its project, and the dashboard's is its own", async ({
  page,
}) => {
  await mockStacks(page)
  await open(page)

  const deployment = row(page, "jd-e111")
  await expect(deployment.locator("[data-workspace-primary]")).toHaveText("shop-stack")
  await expect(deployment).toContainText(/Deployment\s*·\s*jd-e111/)
  const own = row(page, "just-dashboard")
  await expect(own).toContainText("This dashboard")
  await expect(own).toContainText("/opt/just-dashboard")

  // A search finds a deployment by its project's name too.
  await page.getByPlaceholder("Stack, service or image").fill("shop-stack")
  await expect(rows(page)).toHaveCount(1)
  await expect(page.getByText("1 of 8 shown")).toBeVisible()
})

test("without the fleet, a deployment's stack keeps its compose name", async ({ page }) => {
  await mockStacks(page, { fleet: false })
  await open(page)
  await expect(row(page, "jd-e111").locator("[data-workspace-primary]")).toHaveText("jd-e111")
})

for (const width of [1440, 390]) {
  test(`every stack is one row of one height at ${width}px`, async ({ page }) => {
    await mockStacks(page)
    await open(page, width)
    await risen(page)

    const all = width >= 1280 ? rows(page) : narrowRows(page)
    const boxes = await all.evaluateAll((each) =>
      each.map((row) => {
        const box = row.getBoundingClientRect()
        return { top: box.top, height: box.height }
      }),
    )
    expect(boxes).toHaveLength(8)
    expect(new Set(boxes.map((box) => Math.round(box.height))).size).toBe(1)

    // The services are the stack's page: no row lists them.
    await expect(page.getByText("ghcr.io/acme/shop-api:2.4.1")).toHaveCount(0)

    if (width >= 1280) {
      // Read down their columns: every state starts on one edge, every figure ends on one.
      const edge = (selector: string, side: "left" | "right") =>
        rows(page)
          .locator(selector)
          .evaluateAll(
            (all, at) => all.map((each) => Math.round(each.getBoundingClientRect()[at])),
            side,
          )
      expect(new Set(await edge("[data-stack-state]", "left")).size).toBe(1)
      expect(new Set(await edge("[data-stack-cpu]", "right")).size).toBe(1)
      expect(new Set(await edge("[data-stack-memory]", "right")).size).toBe(1)
      expect(new Set(await edge("[data-workspace-primary]", "left")).size).toBe(1)
    } else {
      // Nothing is chosen on a phone, and a row's verbs stand beside its name.
      await expect(page.getByRole("checkbox")).toHaveCount(0)
      const shop = page.locator('li[data-workspace-item="stack:shop"]')
      await expect(shop).toContainText("4 of 4 up")
      const name = await shop.locator("[data-workspace-primary]").boundingBox()
      const more = await shop.getByRole("button", { name: "More actions for shop" }).boundingBox()
      expect(Math.abs(name!.y + name!.height / 2 - (more!.y + more!.height / 2))).toBeLessThan(8)
      // A leftover container is said on a phone's row as on a wide one.
      await expect(page.locator('li[data-workspace-item="stack:analytics"]')).toContainText(
        "2 of 2 up · 1 orphan",
      )
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflow).toBeLessThanOrEqual(1)
    }
  })
}

test("the heading holds to the top of the sheet as the list scrolls", async ({ page }) => {
  await mockStacks(page)
  await page.setViewportSize({ width: 1440, height: 420 })
  await page.goto("/docker/stacks")
  await expect(rows(page)).toHaveCount(8, { timeout: 20_000 })

  const sheet = page.locator("[data-workspace-shell-scroll]")
  await sheet.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
  const heading = page.getByRole("columnheader", { name: "Stack", exact: true })
  const top = await sheet.evaluate((el) => el.getBoundingClientRect().top)
  const offset = async () => Math.round((await heading.boundingBox())!.y - top)
  await expect.poll(offset).toBeGreaterThanOrEqual(0)
  expect(await offset()).toBeLessThan(12)
})

test("the state chips count and narrow, and the verdict is the failing chip", async ({ page }) => {
  await mockStacks(page)
  await open(page)

  const chips = page.getByRole("group", { name: "Filters" })
  await expect(chips.getByRole("button", { name: /^Running/ })).toContainText("4")
  await expect(chips.getByRole("button", { name: /^Failing/ })).toContainText("2")
  await expect(chips.getByRole("button", { name: /^Stopped/ })).toContainText("1")
  await chips.getByRole("button", { name: /^Not deployed/ }).click()
  await expect(rows(page)).toHaveCount(1)
  await expect(row(page, "wiki")).toBeVisible()
  await chips.getByRole("button", { name: "Clear every filter" }).click()
  await expect(rows(page)).toHaveCount(8)

  const verdict = page
    .locator("[data-slot='host-identity']")
    .getByRole("button", { name: /2 stacks failing/ })
  await verdict.click()
  await expect(verdict).toHaveAttribute("aria-pressed", "true")
  await expect(rows(page)).toHaveCount(2)
  await expect(chips.getByRole("button", { name: /^Failing/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
})

test("the kind menu narrows to deployments, compose projects or the dashboard", async ({
  page,
}) => {
  await mockStacks(page)
  await open(page)

  await page.getByRole("button", { name: "Kind: every stack" }).click()
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitemradio", { name: /^Compose projects/ })).toContainText("6")
  await menu.getByRole("menuitemradio", { name: /^Deployments/ }).click()
  await expect(rows(page)).toHaveCount(1)
  await expect(row(page, "jd-e111")).toBeVisible()
  await expect(page.getByRole("button", { name: "Kind: Deployments" })).toBeVisible()
})

test("a heading sorts the list, heaviest first", async ({ page }) => {
  await mockStacks(page)
  await open(page)

  const first = () => rows(page).first().getAttribute("data-workspace-item")
  await page.getByRole("button", { name: "Memory", exact: true }).click()
  await expect.poll(first).toBe("stack:analytics")
  await expect(page.getByRole("columnheader", { name: "Memory" })).toHaveAttribute(
    "aria-sort",
    "descending",
  )
  await page.getByRole("button", { name: "CPU", exact: true }).click()
  await expect.poll(first).toBe("stack:shop")
  // Nothing running is neither heaviest nor lightest: last in either direction.
  const last = () => rows(page).last().getAttribute("data-workspace-item")
  await expect.poll(last).toBe("stack:wiki")
  await page.getByRole("button", { name: "CPU", exact: true }).click()
  await expect.poll(last).toBe("stack:wiki")
})

// A 137 is docker stop's SIGKILL unless the event log says the kernel sent
// it, as the overview's cards and Activity read it: the strip reads the same.
test("a stack's strip draws a service killed for memory red, from the event log", async ({
  page,
}) => {
  await mockStacks(page)
  await open(page)
  const strip = row(page, "monitoring").getByRole("img", { name: /alertmanager/ })
  await expect(strip).toHaveAccessibleName(/alertmanager killed for memory/)
  await expect(strip.locator("[title='alertmanager: killed for memory']")).toHaveClass(
    /bg-destructive/,
  )
})

// The listing carries Docker's own flag, so a kill the event log has not
// got yet still reads red.
test("a fresh kill for memory reads red before the event log has it", async ({ page }) => {
  const alertmanager = CONTAINERS.find((c) => c.name.includes("alertmanager"))!
  const before = EVENTS.find((e) => e.id === alertmanager.id)!
  const events = [
    ...EVENTS.filter((e) => e.id !== alertmanager.id),
    {
      ...before,
      action: "start",
      time: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
      exitCode: undefined,
      message: "alertmanager started",
    },
  ]
  await mockStacks(page, {
    containers: CONTAINERS.map((c) => (c.id === alertmanager.id ? { ...c, oomKilled: true } : c)),
    events,
  })
  await open(page)
  const strip = row(page, "monitoring").getByRole("img", { name: /alertmanager/ })
  await expect(strip).toHaveAccessibleName(/alertmanager killed for memory/, { timeout: 5_000 })
})

test("a Compose job from another page holds just its own stack", async ({ page }) => {
  const mocks = await mockStacks(page)
  await page.route("**/api/v1/jobs/", (route) =>
    route.fulfill({
      json: [{ id: "running", kind: "docker.compose.wiki.up", target: "wiki", status: "running" }],
    }),
  )
  await open(page)
  const wiki = row(page, "wiki")
  await expect(wiki).toContainText("Running Compose")
  await expect(wiki.getByRole("button", { name: "Deploy", exact: true })).toBeDisabled()
  await expect(row(page, "n8n").getByRole("button", { name: "Deploy", exact: true })).toBeEnabled()
  await duringRefresh(page, "/jobs/", async () => {
    await expect(wiki.getByRole("button", { name: "Deploy", exact: true })).toBeDisabled()
    await expect(wiki).toContainText("Running Compose")
  })
  expect(mocks.actions).toEqual([])
})

test("a deploy from a row says so in its state and does not change its height", async ({
  page,
}) => {
  const mocks = await mockStacks(page)
  let finish!: () => void
  const running = new Promise<void>((resolve) => (finish = resolve))
  await page.route("**/api/v1/docker/stacks/wiki/up", async (route) => {
    await running
    await route.fallback()
  })
  await open(page)
  await risen(page)

  const wiki = row(page, "wiki")
  const before = await wiki.boundingBox()
  await wiki.getByRole("button", { name: "Deploy", exact: true }).click()
  await expect(wiki).toContainText("Deploying…")
  expect(await wiki.boundingBox()).toEqual(before)

  finish()
  await expect.poll(() => mocks.actions).toEqual(["wiki/up"])
  // A stack that is wholly up has nothing to deploy from its row.
  await expect(row(page, "shop").getByRole("button", { name: "Deploy", exact: true })).toHaveCount(
    0,
  )
  // One running but failing its check is offered Deploy, as a bulk Deploy reaches it.
  await expect(row(page, "n8n").getByRole("button", { name: "Deploy", exact: true })).toBeVisible()
})

test("a stack whose jobs ran and finished reads as done, and Deploy waits in its menu", async ({
  page,
}) => {
  const jobs = {
    name: "jobs",
    workingDir: "/srv/jobs",
    configFiles: ["/srv/jobs/compose.yaml"],
    services: [
      {
        name: "migrate",
        container: "f".repeat(64),
        state: "exited",
        status: "Exited (0) 2 hours ago",
        image: "busybox:1.36",
        ports: [],
        finished: true,
      },
    ],
    running: 0,
    total: 1,
    managed: true,
    declared: ["migrate"],
    declaredSource: "file",
    containers: 1,
    deployed: true,
    orphans: [],
    state: "finished",
    summary: "Finished · 1/1 services",
  }
  const mocks = await mockStacks(page, { stacks: [...STACKS, jobs] })
  await open(page)

  const jobsRow = row(page, "jobs")
  await expect(jobsRow.getByRole("img", { name: "migrate finished" })).toBeVisible()
  await expect(jobsRow).not.toContainText("down")
  // Its row says Finished, and so does the chip it is counted under: the
  // Stopped chip still counts only mailserver.
  const chips = page.getByRole("group", { name: "Filters" })
  await expect(chips.getByRole("button", { name: /^Stopped/ })).toContainText("1")
  await expect(chips.getByRole("button", { name: /^Finished/ })).toContainText("1")
  await chips.getByRole("button", { name: /^Finished/ }).click()
  await expect(rows(page)).toHaveCount(1)
  await expect(jobsRow).toBeVisible()
  await chips.getByRole("button", { name: "Clear every filter" }).click()
  await expect(jobsRow.getByRole("button", { name: "Deploy", exact: true })).toHaveCount(0)
  await jobsRow.getByRole("button", { name: "More actions for jobs" }).click()
  await expect(page.getByRole("menuitem", { name: "Deploy", exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)

  // A bulk Deploy reaches what is not wholly up, and a finished stack is done.
  await page.getByRole("checkbox", { name: "Choose every stack shown" }).click()
  await bar(page).getByRole("button", { name: "Deploy 4 stacks" }).click()
  await expect
    .poll(() => [...mocks.actions].sort())
    .toEqual(["mailserver", "monitoring", "n8n", "wiki"].map((name) => `${name}/up`))
})

test("a failing stack on a phone keeps its port and groups its commands behind one menu", async ({
  page,
}) => {
  const mocks = await mockStacks(page)
  await open(page, 390)
  const stack = page.locator('li[data-workspace-item="stack:n8n"]')
  const cause = stack.getByText("n8n failing its check")
  await expect(cause).toBeVisible()
  expect(
    await cause.evaluate((el) => el.parentElement!.scrollWidth <= el.parentElement!.clientWidth),
  ).toBe(true)
  await expect(stack.getByText("5678 → 5678")).toBeVisible()
  const shop = page.locator('li[data-workspace-item="stack:shop"]')
  await expect(shop.getByText("80 → 80", { exact: true })).toBeVisible()
  const extra = shop.getByRole("button", { name: "+3 more published ports" })
  await expect(extra).toHaveText("+3")
  await extra.click()
  const ports = page.getByRole("dialog", { name: "+3 more published ports" })
  await expectPhoneScreen(ports, "task", 390, 900)
  await expectPhoneBack(ports, "Close")
  await expect(ports).toContainText("443 → 443")
  await page.keyboard.press("Escape")
  await expect(extra).toBeFocused()
  await expect(stack.getByRole("button", { name: /^(Deploy|Restart|Stop)$/ })).toHaveCount(0)
  await stack.getByRole("button", { name: "More actions for n8n" }).click()
  for (const name of ["Deploy", "Restart", "Stop"]) {
    await expect(page.getByRole("menuitem", { name, exact: true })).toBeVisible()
  }
  await page.getByRole("menuitem", { name: "Stop", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("docker compose stop")
  await dialog.getByRole("button", { name: "Cancel" }).click()
  expect(mocks.actions).toEqual([])
})

test("Restart and Stop ask first, and say the command they run", async ({ page }) => {
  const mocks = await mockStacks(page)
  await open(page)

  await row(page, "shop").getByRole("button", { name: "Stop", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("docker compose stop")
  await dialog.getByRole("button", { name: "Stop", exact: true }).click()
  await expect.poll(() => mocks.actions).toEqual(["shop/stop"])
})

test("Stop and remove asks for the stack's name typed", async ({ page }) => {
  const mocks = await mockStacks(page)
  await open(page)

  await row(page, "shop").getByRole("button", { name: "More actions for shop" }).click()
  await page.getByRole("menuitem", { name: "Stop & remove stack" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("docker compose down")
  const confirm = dialog.getByRole("button", { name: "Stop & remove" })
  await expect(confirm).toBeDisabled()
  await dialog.getByPlaceholder("Type the phrase above").fill("shop")
  await confirm.click()
  await expect.poll(() => mocks.actions).toEqual(["shop/down"])
  expect(mocks.phrases["shop/down"]).toBe("shop")
})

test("a row's menu holds the ways into the stack, as words", async ({ page }) => {
  await mockStacks(page)
  await open(page)

  await row(page, "shop").getByRole("button", { name: "More actions for shop" }).click()
  const menu = page.getByRole("menu")
  for (const name of ["Open", "Logs", "Compose file", "Files", "Open a shell here"]) {
    await expect(menu.getByRole("menuitem", { name, exact: true })).toBeVisible()
  }
  // Opening the menu is not opening the stack.
  await expect(page).toHaveURL(/\/docker\/stacks$/)
  await menu.getByRole("menuitem", { name: "Logs" }).click()
  await expect(page).toHaveURL(/\/docker\/stacks\/shop\?tab=logs$/, NAVIGATION)
})

test("the dashboard's own stack keeps the ways in and no compose verb", async ({ page }) => {
  await mockStacks(page)
  await open(page)

  const own = row(page, "just-dashboard")
  await expect(own.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0)
  await expect(own.getByRole("button", { name: "Restart", exact: true })).toHaveCount(0)
  await own.getByRole("button", { name: /^More actions for just-dashboard/ }).click()
  await expect(page.getByRole("menuitem", { name: "Open", exact: true })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Stop & remove stack" })).toHaveCount(0)
})

test("a stack the server says is the dashboard's own is held as it, though nothing listed says so", async ({
  page,
}) => {
  // Known to the server by the data directory it mounts, which no listing
  // here carries; its routes refuse the verbs, so the row offers none.
  await mockStacks(page, {
    stacks: STACKS.map((each) => (each.name === "analytics" ? { ...each, own: true } : each)),
  })
  await open(page)

  const own = row(page, "analytics")
  await expect(own.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0)
  await expect(own.getByRole("button", { name: "Restart", exact: true })).toHaveCount(0)
  await expect(own.getByRole("checkbox")).toBeDisabled()
  await own.getByRole("button", { name: /^More actions for analytics/ }).click()
  await expect(page.getByRole("menuitem", { name: "Open", exact: true })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Stop & remove stack" })).toHaveCount(0)
  // Another stack stays one a verb reaches.
  await page.keyboard.press("Escape")
  await expect(row(page, "shop").getByRole("checkbox")).toBeEnabled()
})

test("chosen stacks are stopped together, never the dashboard's own", async ({ page }) => {
  const mocks = await mockStacks(page)
  await open(page)

  await expect(row(page, "just-dashboard").getByRole("checkbox")).toBeDisabled()
  // Why it cannot be chosen reaches a keyboard and a screen reader, not only a pointer's title.
  await expect(row(page, "just-dashboard").getByRole("checkbox")).toHaveAccessibleDescription(
    /dashboard's own stack/,
  )
  await page.getByRole("checkbox", { name: "Choose every stack shown" }).click()
  await expect(bar(page)).toContainText("7 stacks chosen")
  // Deploy reaches what is not wholly up; Restart and Stop what runs.
  await expect(bar(page).getByRole("button", { name: "Deploy 4 stacks" })).toBeVisible()
  await expect(bar(page).getByRole("button", { name: "Restart 5 stacks" })).toBeVisible()
  await bar(page).getByRole("button", { name: "Stop 5 stacks" }).click()

  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("docker compose stop")
  // A deployment stopped here reads as down; its own page says it was meant.
  await expect(dialog.getByRole("link", { name: "shop-stack" })).toBeVisible()
  await dialog.getByRole("button", { name: "Stop 5" }).click()
  await expect
    .poll(() => [...mocks.actions].sort())
    .toEqual(["analytics", "jd-e111", "monitoring", "n8n", "shop"].map((name) => `${name}/stop`))
  expect(mocks.actions.some((each) => each.startsWith("just-dashboard"))).toBe(false)
  await expect(bar(page)).toHaveCount(0)
})

test("a chosen row's product tiles are cut in its fill, not the page's ground", async ({
  page,
}) => {
  await mockStacks(page)
  await open(page)

  const shop = row(page, "shop")
  await shop.getByRole("checkbox").click()
  await expect(shop).toHaveAttribute("data-chosen", "true")
  await expect
    .poll(() =>
      shop.evaluate((each) => {
        const fill = getComputedStyle(each).backgroundColor
        // The tiles are what draws a ring in the stack's cell: shop's three products.
        const cell = each.querySelector("[role=cell]:has([data-workspace-primary])")!
        const tiles = [...cell.querySelectorAll("span")].filter(
          (tile) => getComputedStyle(tile).boxShadow !== "none",
        )
        return (
          tiles.length > 1 && tiles.every((tile) => getComputedStyle(tile).boxShadow.includes(fill))
        )
      }),
    )
    .toBe(true)
})

test("Escape lets go of the chosen stacks before the filters", async ({ page }) => {
  await mockStacks(page)
  await open(page)

  await page.getByRole("button", { name: /^Running/ }).click()
  await row(page, "shop").getByRole("checkbox").click()
  await expect(bar(page)).toContainText("1 stack chosen")
  await page.keyboard.press("Escape")
  await expect(bar(page)).toHaveCount(0)
  await expect(rows(page)).toHaveCount(4)
  await page.keyboard.press("Escape")
  await expect(rows(page)).toHaveCount(8)
})

test("searching an image finds the stacks running it, and each says which service", async ({
  page,
}) => {
  await mockStacks(page)
  await open(page)
  await risen(page)
  const height = (await row(page, "shop").boundingBox())!.height

  await page.getByPlaceholder("Stack, service or image").fill("postgres")
  await expect(rows(page)).toHaveCount(3)
  await expect(row(page, "shop")).toContainText("matches db")
  await expect(row(page, "n8n")).toContainText("matches postgres")
  // A deployment found by a service says which too, after whose it is.
  await expect(row(page, "jd-e111")).toContainText("Deployment·matches db")
  await expect(row(page, "jd-e111")).not.toContainText("jd-e111")
  // Said on the line the directory was on: the row is no taller for it.
  await expect(row(page, "shop")).not.toContainText("/srv/shop")
  expect((await row(page, "shop").boundingBox())!.height).toBe(height)

  await page.getByPlaceholder("Stack, service or image").fill("nothing-runs-this")
  await expect(page.getByText("Nothing matches those filters")).toBeVisible()
  await page.getByRole("button", { name: "Clear filters" }).click()
  await expect(rows(page)).toHaveCount(8)
})

test("a read-only account sees the stacks and no command it cannot use", async ({ page }) => {
  await mockStacks(page)
  await readOnly(page)
  await open(page)

  await expect(rows(page)).toHaveCount(8)
  await expect(page.getByRole("button", { name: "Create stack" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Deploy", exact: true })).toHaveCount(0)
  await expect(page.getByRole("checkbox")).toHaveCount(0)
  await row(page, "shop").getByRole("button", { name: "More actions for shop" }).click()
  await expect(page.getByRole("menuitem", { name: "Open", exact: true })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Open a shell here" })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Stop & remove stack" })).toHaveCount(0)
})

test("Create stack is the line's one command and opens its form", async ({ page }) => {
  await mockStacks(page)
  await open(page)

  await page
    .locator("[data-slot='host-identity']")
    .getByRole("button", { name: "Create stack" })
    .click()
  const dialog = page.getByRole("dialog", { name: "Create stack" })
  await expect(dialog.getByLabel("Name")).toBeVisible()
  const create = dialog.getByRole("button", { name: "Create" })
  await expect(create).toBeDisabled()
  await page.setViewportSize({ width: 320, height: 740 })
  await expect(dialog).toContainText("compose.yaml")
  await expect(dialog).toContainText("Nothing runs until you bring the stack up")
  await expect(dialog.getByLabel("Directory")).toHaveAccessibleDescription(
    /first configured Compose directory/,
  )
  await dialog.getByLabel("Name").fill("_invalid")
  await expect(dialog.getByLabel("Name")).toHaveAttribute("aria-invalid", "true")
  await expect(create).toBeDisabled()
  await dialog.getByLabel("Name").fill("my-app")
  await expect(create).toBeEnabled()
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test("the address that opened a stack's sheet lands on the stack's page", async ({ page }) => {
  await mockStacks(page)
  await page.goto("/docker/stacks?stack=shop")
  await expect(page).toHaveURL(/\/docker\/stacks\/shop$/, NAVIGATION)
})

test("a server with no stacks offers to create one", async ({ page }) => {
  await mockStacks(page, { stacks: [], containers: [], stats: [] })
  await page.goto("/docker/stacks")
  await expect(page.getByText("No compose stacks found")).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole("button", { name: "Create stack" }).first()).toBeVisible()
  await expect(page.getByRole("table", { name: "Stacks" })).toHaveCount(0)
})

for (const width of [1440, 820, 390]) {
  test(`the line and the rows hold their place while the stacks are read at ${width}px`, async ({
    page,
  }) => {
    await mockStacks(page)
    let land!: () => void
    const held = new Promise<void>((resolve) => (land = resolve))
    await page.route("**/api/v1/docker/stacks/", async (route) => {
      await held
      await route.fallback()
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker/stacks")

    const identity = page.locator("[data-slot='host-identity']")
    const ghost = page.locator("[data-slot=stack-ghosts] > *").first()
    await expect(ghost).toBeVisible({ timeout: 20_000 })
    await risen(page)
    const before = await ghost.boundingBox()
    const line = await identity.boundingBox()

    land()
    const visible = width >= 1280 ? rows(page) : narrowRows(page)
    await expect(visible.first()).toBeVisible()
    await risen(page)
    const first = await visible.first().boundingBox()
    expect(Math.round(first!.y)).toBe(Math.round(before!.y))
    expect(Math.round(first!.height)).toBe(Math.round(before!.height))
    expect(await identity.boundingBox()).toEqual(line)
  })
}

/** Waits for the list's animations to end, so a box read is not one read mid-motion. */
const still = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(
        () =>
          document
            .querySelector("[data-slot=stack-list]")
            ?.getAnimations({ subtree: true })
            // A running stack's dot breathes for as long as the feed flows.
            .filter(
              (each) =>
                each.playState === "running" &&
                each.effect?.getComputedTiming().iterations !== Infinity,
            ).length ?? 0,
      ),
    )
    .toBe(0)

test("a row keeps its height and place hovered, with its menu open, and chosen", async ({
  page,
}) => {
  await mockStacks(page)
  await open(page)
  await risen(page)
  await still(page)

  const shop = row(page, "shop")
  const below = row(page, "jd-e111")
  const place = async () => ({
    shop: await shop.boundingBox(),
    below: (await below.boundingBox())!.y,
  })
  const before = await place()

  await shop.hover()
  await still(page)
  expect(await place()).toEqual(before)

  await shop.getByRole("button", { name: "More actions for shop" }).click()
  await expect(page.getByRole("menu")).toBeVisible()
  await still(page)
  expect(await place()).toEqual(before)
  await page.keyboard.press("Escape")
  // A closing menu hands focus back to its trigger after its exit.
  await expect(page.getByRole("menu")).toHaveCount(0)

  await shop.getByRole("checkbox").click()
  await expect(shop).toHaveAttribute("data-chosen", "true")
  await still(page)
  expect(await place()).toEqual(before)
})

test("a stack with no compose file it can reach is read-only: no box to tick, no compose verb", async ({
  page,
}) => {
  const stacks = STACKS.map((each) =>
    each.name === "analytics" ? { ...each, managed: false } : each,
  )
  await mockStacks(page, { stacks })
  await open(page)

  const analytics = row(page, "analytics")
  await expect(analytics).toContainText("read-only")
  await expect(analytics.getByRole("checkbox")).toBeDisabled()
  await expect(analytics.locator("label[title]")).toHaveAttribute("title", /No compose file/)
  for (const name of ["Deploy", "Restart", "Stop"]) {
    await expect(analytics.getByRole("button", { name, exact: true })).toHaveCount(0)
  }
  await analytics.getByRole("button", { name: "More actions for analytics" }).click()
  await expect(page.getByRole("menuitem", { name: "Open", exact: true })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Pull & redeploy" })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Stop & remove stack" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)

  // Every stack shown that can be chosen: not it, and not the dashboard's own.
  await page.getByRole("checkbox", { name: "Choose every stack shown" }).click()
  await expect(bar(page)).toContainText("6 stacks chosen")
  await expect(analytics.getByRole("checkbox")).not.toBeChecked()
})

test("Deploy reaches what is not wholly up without asking; Restart names what it reaches", async ({
  page,
}) => {
  const mocks = await mockStacks(page)
  await open(page)
  // The dialog lists the names the rows had at the press: wait for the fleet's.
  await expect(row(page, "jd-e111")).toContainText("shop-stack")

  await page.getByRole("checkbox", { name: "Choose every stack shown" }).click()
  await bar(page).getByRole("button", { name: "Restart 5 stacks" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("docker compose restart")
  // By what the list calls them: the deployment by its project.
  await expect(dialog).toContainText("shop-stack")
  await expect(dialog).not.toContainText("jd-e111")
  await expect(dialog).not.toContainText("just-dashboard")
  // Only a Stop is told a deployment's own page stops it properly.
  await expect(dialog.getByRole("link", { name: "shop-stack" })).toHaveCount(0)
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog).toHaveCount(0)
  expect(mocks.actions).toEqual([])

  await bar(page).getByRole("button", { name: "Deploy 4 stacks" }).click()
  await expect
    .poll(() => [...mocks.actions].sort())
    .toEqual(["mailserver", "monitoring", "n8n", "wiki"].map((name) => `${name}/up`))
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(toasts(page)).toContainText("4 stacks deployed")
  await expect(bar(page)).toHaveCount(0)
})

test("a bulk Stop goes three at a time, waits out the budget, and keeps only the failure chosen", async ({
  page,
}) => {
  test.setTimeout(60_000)
  const mocks = await mockStacks(page, {
    slowMs: 400,
    refusals: { monitoring: 1 },
    failing: { n8n: "n8n refused: device or resource busy" },
  })
  await open(page)

  await page.getByRole("checkbox", { name: "Choose every stack shown" }).click()
  await bar(page).getByRole("button", { name: "Stop 5 stacks" }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: "Stop 5" }).click()
  await expect(dialog).toHaveCount(0, { timeout: 30_000 })

  // The refusal was sent again once the budget let it, and never counted as a failure.
  expect(mocks.calls.filter((call) => call.status === 429)).toEqual([
    { key: "monitoring/stop", status: 429 },
  ])
  expect([...mocks.actions].sort()).toEqual(
    ["analytics", "jd-e111", "monitoring", "shop"].map((name) => `${name}/stop`),
  )
  expect(mocks.peak).toBeLessThanOrEqual(3)
  expect(mocks.peak).toBeGreaterThanOrEqual(2)

  // One toast, naming the one that failed and why.
  await expect(toasts(page)).toHaveCount(1)
  await expect(toasts(page)).toContainText("Could not stop n8n (4 stopped)")
  await expect(toasts(page)).toContainText("device or resource busy")
  await expect(bar(page)).toContainText("1 stack chosen")
  await expect(row(page, "n8n").getByRole("checkbox")).toBeChecked()
  await expect(page.locator("[role=row][data-chosen]")).toHaveCount(1)
})

test("Escape lets go of the kind before the state", async ({ page }) => {
  await mockStacks(page)
  await open(page)

  await page.getByRole("button", { name: /^Running/ }).click()
  await page.getByRole("button", { name: "Kind: every stack" }).click()
  await page.getByRole("menuitemradio", { name: /^Compose projects/ }).click()
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(rows(page)).toHaveCount(2)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: "Kind: every stack" })).toBeVisible()
  await expect(rows(page)).toHaveCount(4)
  await page.keyboard.press("Escape")
  await expect(rows(page)).toHaveCount(8)
})

test("with one kind of stack there is no kind menu", async ({ page }) => {
  const compose = new Set(["shop", "monitoring", "n8n", "analytics", "mailserver", "wiki"])
  const ours = (each: { composeStack: string }) => compose.has(each.composeStack)
  await mockStacks(page, {
    stacks: STACKS.filter((each) => compose.has(each.name)),
    containers: CONTAINERS.filter(ours),
    // A stat is named `<stack>-<service>-1`, and none of these stacks has a dash in its name.
    stats: STATS.filter((stat) => compose.has(stat.name.split("-")[0])),
  })
  await open(page)
  await expect(rows(page)).toHaveCount(6)
  await expect(page.getByRole("button", { name: /^Kind:/ })).toHaveCount(0)
})

// A feed that stops on an open socket, as a hung daemon's does: the toolbar
// says so and no dot breathes over the last figures it sent.
test("a containers feed that goes silent says not updating", async ({ page }) => {
  test.setTimeout(60_000)
  await mockStacks(page)
  let beats = 0
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    const send = () => {
      ws.send(JSON.stringify({ type: "containers", data: CONTAINERS }))
      ws.send(JSON.stringify({ type: "stats", data: STATS }))
      beats += 1
    }
    send()
    const timer = setInterval(() => {
      if (beats >= 4) return clearInterval(timer)
      send()
    }, 2_000)
    ws.onClose(() => clearInterval(timer))
  })
  await open(page)

  const toolbar = page.locator("[data-slot=list-toolbar]")
  await expect(toolbar.getByText("Live", { exact: true })).toBeVisible()
  await expect(row(page, "shop").locator(".animate-breathe")).toHaveCount(1)
  await expect(toolbar.getByText("Not updating", { exact: true })).toBeVisible({ timeout: 30_000 })
  expect(beats).toBe(4)
  await expect(rows(page).locator(".animate-breathe")).toHaveCount(0)
  await expect(rows(page)).toHaveCount(8)
})

test("a remembered kind holds while the containers say who runs what", async ({ page }) => {
  await mockStacks(page)
  // The containers socket says who owns a stack; this one waits to be let go.
  let release = () => {}
  let held = false
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    const send = () => {
      ws.send(JSON.stringify({ type: "containers", data: CONTAINERS }))
      ws.send(JSON.stringify({ type: "stats", data: STATS }))
    }
    if (held) release = send
    else send()
  })
  await open(page)
  await page.getByRole("button", { name: "Kind: every stack" }).click()
  await page.getByRole("menuitemradio", { name: /^Deployments/ }).click()
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(rows(page)).toHaveCount(1)

  held = true
  await page.reload()
  // The stacks are read, but not yet whose they are: the kind stays chosen
  // and the list waits in its ghosts rather than showing every stack.
  await expect(page.getByRole("button", { name: "Kind: Deployments" })).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.locator("[data-slot=stack-list][aria-busy=true]")).toBeVisible()
  await expect(rows(page)).toHaveCount(0)
  release()
  await expect(rows(page)).toHaveCount(1)
  await expect(row(page, "jd-e111")).toContainText("shop-stack")
})
