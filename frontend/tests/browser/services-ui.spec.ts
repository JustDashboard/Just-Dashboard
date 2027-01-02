import { choosePageView } from "./page-views"
import { expectPressBox } from "./press-box"
import { expect, test } from "@playwright/test"
import { mockServices, NGINX_DETAIL, NOW, SYSTEMD_LIST, UNITS } from "./services-fixture"
import { stillFrame } from "./risen"
import { expectRowIsOneStop } from "./row-name-stop"

test.use({ viewport: { width: 1440, height: 900 } })

// Other specs can load this fixture long before a worker reaches Services.
// Read every sample at the instant its boot and change times were measured.
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW))
})

/**
 * The Services page against a host whose services carry their live readings:
 * the identity line and its verdict, what changed in the last day, the
 * table's chips and readings, and each unit's own
 * page: a running unit's figures, where it runs, command
 * and processes, a failed one's story, a restart loop's, every view, Control,
 * and the return to the table. `processes-ui.spec.ts` keeps the
 * older backend's shape, without readings, opening the same page.
 */

const rowNames = (page: import("@playwright/test").Page) =>
  page
    .locator("[data-slot='table-row'] [data-slot='table-cell']:first-child button")
    .allInnerTexts()

test("the page opens on the host, who is busy and what changed, with no tiles", async ({
  page,
}) => {
  await mockServices(page)
  await page.goto("/processes/services")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("srv-1")
  await expect(identity).toContainText("systemd 257")
  await expect(identity).toContainText("26 of 38 services active")
  await expect(identity).toContainText("24 start on boot")
  await expect(identity).toContainText("booted 3d 4h ago")
  await expect(identity.getByRole("button", { name: "Reload unit files" })).toBeVisible()
  await expect(page.locator("[data-slot='stat-tile']")).toHaveCount(0)

  // What changed in the last day is the line's fact: the restart in progress,
  // the failure, the restart a reader made, and not the boot's own starts.
  // There is no band: who is busy is the table's columns.
  await expect(identity).toContainText("9 changed in the last day")
  await expect(page.locator("[data-slot='service-band']")).toHaveCount(0)
  await expect(page.getByRole("row", { name: /^mongod\.service/ })).toContainText("1.2 GB")

  // A row opens the unit.
  await page.locator("tr[data-workspace-item='nginx.service'] [data-workspace-primary]").click()
  await expect(page).toHaveURL(/\/processes\/services\/nginx\.service$/)
  await expect(page.locator("[data-slot='host-identity']")).toContainText("nginx")
})

test("the Order menu ranks who is busiest and what changed, where the band did, and lets go", async ({
  page,
}) => {
  await mockServices(page)
  await page.goto("/processes/services")
  const order = page.getByRole("button", { name: "Order: Failed first" })
  await order.click()
  await page.getByRole("menuitemradio", { name: "Most processor" }).click()
  await expect(page.getByRole("button", { name: "Order: Most processor" })).toBeVisible()
  await expect(page.locator("[data-slot=panel-footer]")).toContainText("Most processor")
  await expect
    .poll(async () => (await rowNames(page)).slice(0, 3))
    .toEqual(["mongod.service", "prometheus.service", "docker.service"])

  await page.getByRole("button", { name: "Order: Most processor" }).click()
  await page.getByRole("menuitemradio", { name: "Most memory" }).click()
  await expect.poll(async () => (await rowNames(page))[0]).toBe("mongod.service")

  // What the line counts as changed in the last day, newest first: the
  // restart in progress, then the failure, as the band's Recent block listed.
  await page.getByRole("button", { name: "Order: Most memory" }).click()
  await page.getByRole("menuitemradio", { name: "Recently changed" }).click()
  await expect
    .poll(async () => (await rowNames(page)).slice(0, 2))
    .toEqual(["redis-server.service", "postgresql.service"])

  await page.getByRole("button", { name: "Order: Recently changed" }).click()
  await page.getByRole("menuitemradio", { name: "Failed first" }).click()
  await expect
    .poll(async () => (await rowNames(page)).slice(0, 2))
    .toEqual(["postgresql.service", "certbot.service"])
})

test("returning from a service keeps the table's order", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await mockServices(page)
  await page.goto("/processes/services")
  await page.getByRole("button", { name: "Order: Failed first" }).click()
  await page.getByRole("menuitemradio", { name: "Most memory" }).click()
  await expect.poll(async () => (await rowNames(page))[0]).toBe("mongod.service")
  await page.goto("/processes/services/postgresql.service")
  await page.getByRole("main").getByRole("link", { name: "Services", exact: true }).click()
  await expect.poll(async () => (await rowNames(page))[0]).toBe("mongod.service")
})

test("the chips count and narrow, the verdict narrows to the failed, and Escape lets go", async ({
  page,
}) => {
  await mockServices(page)
  await page.goto("/processes/services")

  const states = page.locator("[aria-label='State']")
  await expect(states.getByRole("button", { name: /Active/ })).toContainText("26")
  await expect(states.getByRole("button", { name: /Failed/ })).toContainText("2")
  await expect(states.getByRole("button", { name: /Starting/ })).toContainText("1")
  await expect(states.getByRole("button", { name: /Inactive/ })).toContainText("9")

  // Failed first, and a unit no file defines is counted rather than listed.
  const names = await rowNames(page)
  expect(names.slice(0, 2)).toEqual(["postgresql.service", "certbot.service"])
  expect(names).not.toContain("display-manager.service")
  const footer = page.locator("[data-slot='panel-footer']")
  await expect(footer).toContainText("1 referenced but not installed")
  await expect(footer).not.toContainText("matching")
  await expect(page.locator("[data-slot=panel-count]")).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Any startup\s*38$/ })).toBeVisible()

  await page
    .locator("[data-slot='host-identity']")
    .getByRole("button", { name: /2 services failed/ })
    .click()
  expect(await rowNames(page)).toEqual(["postgresql.service", "certbot.service"])
  await expect(footer).toContainText("2 services matching")
  await expect(states.getByRole("button", { name: /Failed/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )

  // The startup chips narrow within it, and Escape lets go of one filter at a time.
  await page
    .locator("[aria-label='Startup']")
    .getByRole("button", { name: /Static/ })
    .click()
  expect(await rowNames(page)).toEqual(["certbot.service"])
  await page.locator("[data-slot='table-row'] [data-workspace-primary]").first().focus()
  await page.keyboard.press("Escape")
  expect(await rowNames(page)).toEqual(["postgresql.service", "certbot.service"])
  await page.keyboard.press("Escape")
  await expect.poll(async () => (await rowNames(page)).length).toBe(UNITS.length - 1)

  // A link from elsewhere that asks for the failed opens on them.
  await page.goto("/processes/services?state=failed")
  await expect.poll(() => rowNames(page)).toEqual(["postgresql.service", "certbot.service"])
})

test("a long list keeps every name reachable while only nearby actions mount", async ({ page }) => {
  const unit = UNITS.find((entry) => entry.name === "nginx.service")!
  const units = Array.from({ length: 400 }, (_, i) => ({
    ...unit,
    name: `sample-${String(i).padStart(3, "0")}.service`,
  }))
  await mockServices(page, { ...SYSTEMD_LIST, units })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/processes/services")
  const rows = page.locator("tr[data-workspace-item]")
  const narrow = page.locator("li[data-workspace-item]")
  await expect(rows).toHaveCount(400)
  await expect(narrow).toHaveCount(0)
  await expect(rows.first().getByRole("button", { name: "More actions" })).toBeVisible()
  expect(await rows.getByRole("button", { name: "More actions" }).count()).toBeLessThan(60)
  await rows.first().locator("[data-workspace-primary]").focus()
  await page.keyboard.press("End")
  await expect(rows.last().locator("[data-workspace-primary]")).toBeFocused()
  await rows.last().getByRole("button", { name: "More actions" }).click()
  await expect(page.getByRole("menuitem", { name: /Open unit file/ })).toBeVisible()
  await page.keyboard.press("Escape")
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(narrow).toHaveCount(400)
  await expect(rows).toHaveCount(0)
  await page.getByPlaceholder("Name or description").fill("sample-327")
  await expect(narrow).toHaveCount(1)
  await expect(narrow).toContainText("sample-327.service")
  await expect(narrow.getByRole("button", { name: "More actions" })).toBeVisible()
})

test("a service's row is one Tab stop, its name, and Tab goes straight on to its next control", async ({
  page,
}) => {
  // RowLink dropped the ROW_NAME the table never gave it either, so the row
  // stayed a stop of its own beside the name: two presses of Tab a unit.
  await mockServices(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/processes/services")
  const row = page.locator("tr[data-workspace-item='nginx.service']")
  await expect(row).toBeVisible()
  await expectRowIsOneStop(page, row)
})

test("each row says how long it has been in its state and what it is using", async ({ page }) => {
  await mockServices(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/processes/services")

  const row = (name: string) => page.getByRole("row", { name: new RegExp(`^${name}`) })
  await expect(row("postgresql.service")).toContainText("start limit hit · 12m ago")
  await expect(row("certbot.service")).toContainText("exit 1 · 3h 12m ago")
  await expect(row("redis-server.service")).toContainText("7 restarts so far")
  await expect(row("docker.service")).toContainText(/up 3d/)
  await expect(row("docker.service")).toContainText("3.4%")
  await expect(row("docker.service")).toContainText("412.0 MB")
  await expect(row("grafana-server.service")).toContainText("1 restart")
  await expect(row("apt-daily.service")).toContainText("finished 41m ago")
  await expect(row("mysql.service")).toContainText("stopped 6h 30m ago")

  // The verbs the list never offered because the list had no unit file.
  await row("nginx.service").hover()
  await row("nginx.service").getByRole("button", { name: "More actions" }).click()
  await expect(page.getByRole("menuitem", { name: /Open unit file/ })).toBeVisible()
  await page.keyboard.press("Escape")
})

test("a running unit's page is a live readout of it", async ({ page }) => {
  const mocks = await mockServices(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/processes/services/nginx.service")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("A high performance web server")
  await expect(identity).toContainText("starts on boot")
  await expect(identity).toContainText("runs as root")
  await expect(identity.getByRole("link", { name: /main PID 812/ })).toHaveAttribute(
    "href",
    "/processes/812",
  )
  // How exposed it is, in its tone, opening the view that says why.
  await expect(identity.getByRole("button", { name: /exposure 9\.2 · unsafe/ })).toBeVisible()

  // Its readings are sentences on a mark, as a PM2 application's are.
  const lines = page.locator("[data-testid='service-readings'] [data-slot='reading-line']")
  await expect(lines).toHaveCount(4)
  await expect(
    page.locator("[data-testid='service-readings'] [data-slot='stat-tile']"),
  ).toHaveCount(0)
  await lines.nth(0).scrollIntoViewIfNeeded()
  await expect(lines.nth(0)).toContainText("0.9% of a core")
  await expect(lines.locator("svg[role=img]")).toHaveCount(0)
  await expect(lines.nth(1)).toContainText("peak 61.0 MB")
  await expect(lines.nth(2)).toContainText("of 4915")
  await expect(lines.nth(3)).toContainText("on failure, after 5s")

  // The command as it was run, not systemd's record of it, and every step around it.
  const command = page.getByTestId("service-command")
  await expect(command).toContainText("/usr/sbin/nginx -g daemon on; master_process on;")
  await expect(command).not.toContainText("ignore_errors")
  await expect(command).toContainText("-t -q")
  await expect(command).toContainText("start-stop-daemon")

  const how = page.locator("section").filter({ hasText: "How it runs" })
  await expect(how).toContainText("Started when its process forks and the parent exits")
  await expect(how).toContainText("gives up after 5 starts in 10s")
  await expect(how).toContainText("SIGTERM to the main process, then the rest")
  await expect(how).toContainText("with 1 override")
  const used = page.locator("section").filter({ hasText: "Since it started" })
  await expect(used).toContainText("6m 52s")
  await expect(used).toContainText("212.0 MB")
  await expect(used).toContainText("not counted")

  // A unit file changed on disk is said first, with the way to re-read it.
  await expect(page.getByText("Its unit file changed on disk")).toBeVisible()
  await page.getByRole("button", { name: "Reload unit files" }).first().click()
  await expect.poll(() => mocks.actions).toContain("daemon-reload")

  // Reload is offered in the header, where systemd has said the unit takes one.
  await page.getByRole("button", { name: "More actions" }).first().click()
  await expect(page.getByRole("menuitem", { name: /Reload configuration/ })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /Freeze/ })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /Mask/ })).toBeVisible()
  await page.keyboard.press("Escape")
})

test("where it runs says what starts it, what it needs and what it runs", async ({ page }) => {
  const mocks = await mockServices(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/processes/services/nginx.service")
  const picture = page.getByRole("group", { name: "Where it runs" })
  // Two lists, no wired picture.
  await expect(page.locator("[data-slot='wire-lane']")).toHaveCount(0)
  const before = picture.getByRole("list", { name: "Before it" })
  await expect(before).toContainText("Needs")
  await expect(before).toContainText("sysinit.target")
  await expect(before).toContainText("Wanted by")
  await expect(before).toContainText("multi-user.target")

  // Its processes, from the table narrowed to its cgroup: the master, its
  // four workers as one row, the ports the master listens on.
  await expect
    .poll(() => mocks.inventories.some((q) => q.get("group") === "systemd:nginx.service"))
    .toBe(true)
  const runs = picture.getByRole("list", { name: "What it runs" })
  await expect(
    runs.getByRole("link", { name: /Open its main process, nginx \(812\)/ }),
  ).toHaveAttribute("href", "/processes/812")
  await expect(runs).toContainText("nginx × 4")
  await expect(runs).toContainText(":80 :443")
  await expect(runs).toContainText("every interface · 14 open connections")
  await expect(runs).toContainText("The journal")

  await runs.getByRole("button", { name: "Show its 4 nginx processes" }).click()
  await expect(page.getByRole("tab", { name: /Processes/ })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(page).toHaveURL(/\/processes\/services\/nginx\.service\?tab=processes$/)
  const list = page.getByRole("list", { name: "Processes of nginx.service" })
  await expect(list.getByRole("link")).toHaveCount(5)
  await expect(list.getByRole("link").first()).toHaveAttribute("href", "/processes/812")
  await expect(list.getByRole("link").first()).toContainText("main")
})

test("a failed unit's page says why, and leads to its journal", async ({ page }) => {
  const mocks = await mockServices(page)
  await page.goto("/processes/services/postgresql.service")

  await expect(page.getByText("Failed: start limit hit")).toBeVisible()
  await expect(page.getByRole("main")).toContainText(
    "Its main process exited with status 1, 12m ago",
  )
  await expect(page.getByRole("main")).toContainText("restarted 4 times in quick succession")
  // Not running: its last run in place of live figures, and no processes read.
  await expect(page.getByTestId("service-readings")).toHaveCount(0)
  const last = page.locator("section").filter({ hasText: "Last run" })
  await expect(last).toContainText("exit 1")
  await expect(last).toContainText("1.2 GB")
  expect(
    await last
      .locator("dl")
      .evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(" ").length),
  ).toBe(3)
  expect(mocks.inventories).toEqual([])

  // The notice's button; the journal's row under Where it runs goes to the same place.
  await page.getByRole("button", { name: "Read its journal" }).first().click()
  await expect(page.getByRole("tab", { name: "Journal", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect.poll(() => mocks.sockets.at(-1)?.get("source")).toBe("journal:postgresql.service")
})

test("a unit in a restart loop says so, with what it is waiting on", async ({ page }) => {
  await mockServices(page)
  await page.goto("/processes/services/redis-server.service")
  await expect(page.getByText("Restarting after it exited")).toBeVisible()
  await expect(page.getByRole("main")).toContainText("systemd starts it again after 5s")
  await expect(page.getByRole("main")).toContainText("7 automatic restarts so far")
  await page.getByRole("tab", { name: "Limits and security" }).click()
  await expect(page.locator("section").filter({ hasText: "What it may use" })).toContainText(
    "512.0 MB",
  )
  // systemd-analyze could not say; the page says so rather than inventing a score.
  await expect(page.getByText("systemd-analyze is not installed")).toBeVisible()
})

test("the table opens a service with a stable, full-width Unit file", async ({ page }) => {
  await mockServices(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/processes/services")
  await page
    .locator("[data-slot='table-row'] [data-slot='table-cell']:first-child button")
    .filter({ hasText: "postgresql.service" })
    .click()
  await expect(page).toHaveURL(/\/processes\/services\/postgresql\.service$/)

  await expect(page.getByRole("navigation", { name: "Services" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^(Previous|Next) service$/ })).toHaveCount(0)
  await page.getByRole("tab", { name: "Unit file" }).click()
  await page.keyboard.press("Alt+ArrowDown")
  await expect(page.getByRole("tab", { name: "Unit file" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(page).toHaveURL(/\/processes\/services\/postgresql\.service\?tab=file$/)

  await page.getByRole("main").getByRole("link", { name: "Services", exact: true }).click()
  await expect(page).toHaveURL("/processes/services")
})

test("an old link to a unit lands on its page", async ({ page }) => {
  await mockServices(page)
  await page.goto("/processes/services?unit=nginx.service")
  await expect(page).toHaveURL(/\/processes\/services\/nginx\.service$/)
  await expect(page.locator("[data-slot='host-identity']")).toContainText("nginx")
})

test("a unit that is not on the host says so", async ({ page }) => {
  await mockServices(page)
  await page.goto("/processes/services/nothing-here.service")
  await expect(page.getByText("No unit named nothing-here.service on this host")).toBeVisible()
})

test("every view of a unit", async ({ page }) => {
  await mockServices(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/processes/services/nginx.service?tab=dependencies")

  // Dependencies, under the question each answers, each with its state.
  const needs = page.locator("section").filter({ hasText: "What it needs" })
  await expect(needs.getByRole("list", { name: "Requires" })).toContainText("sysinit.target")
  await expect(needs.getByRole("list", { name: "Wants" })).toContainText("Network is Online")
  const conflicts = page.locator("section").filter({ hasText: "What it cannot run with" })
  await expect(conflicts).toContainText("shutdown.target")
  await expect(conflicts).toContainText("inactive")

  // The unit file and its drop-in, as systemd reads them, each opening in Files.
  await page.getByRole("tab", { name: /Unit file/ }).click()
  await expect(page.getByText("Changed on disk since systemd read it")).toBeVisible()
  const texts = page.getByTestId("unit-file-text")
  await expect(texts).toHaveCount(2)
  await expect(texts.nth(0)).toContainText(
    "ExecStart=/usr/sbin/nginx -g 'daemon on; master_process on;'",
  )
  await expect(texts.nth(1)).toContainText("Restart=on-failure")
  await expect(page.getByText("override", { exact: true })).toBeVisible()
  await expect(
    page.getByRole("link", {
      name: "Open /etc/systemd/system/nginx.service.d/override.conf in Files",
    }),
  ).toHaveAttribute(
    "href",
    "/files?path=%2Fetc%2Fsystemd%2Fsystem%2Fnginx.service.d%2Foverride.conf",
  )

  // Its environment, in the container page's table, a credential hidden until revealed.
  await page.getByRole("tab", { name: /Environment/ }).click()
  await expect(page.getByRole("tab", { name: /Environment/ })).toContainText("3")
  await expect(page.getByRole("main")).toContainText("NGINX_WORKERS")
  await expect(page.getByRole("main")).toContainText("Europe/Paris")
  await expect(page.getByRole("main")).not.toContainText("tk_live_7f3a9c21")
  const own = page.getByRole("table", { name: "Set by its unit file" })
  await expect(own.getByRole("row")).toHaveCount(3)
  await own.getByRole("button", { name: "Reveal UPSTREAM_TOKEN" }).click()
  await expect(own.getByRole("row").filter({ hasText: "UPSTREAM_TOKEN" })).toContainText(
    "tk_live_7f3a9c21",
  )
  await own.getByRole("button", { name: "Hide UPSTREAM_TOKEN" }).click()
  const file = page.getByRole("link", { name: "/etc/default/nginx" })
  const processLink = page.getByRole("link", { name: /Its main process's environment, PID 812/ })
  await expect(file).toBeVisible()
  await expect(page.getByText("skipped if missing")).toBeVisible()
  await expect(processLink).toHaveAttribute("href", "/processes/812?tab=environment")
  for (const link of [file, processLink]) {
    await link.scrollIntoViewIfNeeded()
    await expectPressBox(link, 24)
  }

  // How exposed it is, most exposed setting first, and what it may use.
  await page.getByRole("tab", { name: "Limits and security" }).click()
  const exposure = page.getByTestId("service-exposure")
  await expect(exposure).toContainText("9.2")
  await expect(exposure).toContainText("unsafe")
  const settings = page.getByRole("list", { name: "Security settings" }).locator("li")
  await expect(settings.first()).toContainText("PrivateNetwork=")
  await expect(settings.first()).toContainText("+0.5")
  await expect(settings).toHaveCount(10)
  await page.getByRole("button", { name: "Show all 12 settings" }).click()
  await expect(settings).toHaveCount(12)
  const each = page.locator("section").filter({ hasText: "Each of its processes" })
  await expect(each).toContainText("524288")
})

// The environment's filter is one field high on a phone too. Its page box
// took a phone toolbar's whole row, which in the section's column is its
// height: the box swallowed the column and cut the variables to two rows.
test("on a phone a unit's environment shows every variable under a one-line filter", async ({
  page,
}) => {
  await mockServices(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/processes/services/nginx.service?tab=environment")
  const own = page.getByRole("table", { name: "Set by its unit file" })
  await expect(own.getByRole("row")).toHaveCount(3)
  const filter = page.getByLabel("Filter the environment")
  const field = (await filter.boundingBox())!
  const box = (await filter.locator("xpath=..").boundingBox())!
  expect(box.height).toBeLessThanOrEqual(field.height + 1)
  // The table's scroller holds all three rows: nothing is cut off under it.
  const cut = await own.evaluate((table) => {
    const scroller = table.parentElement!
    return scroller.scrollHeight - scroller.clientHeight
  })
  expect(cut).toBeLessThanOrEqual(1)
  await expect(own.getByRole("row").filter({ hasText: "UPSTREAM_TOKEN" })).toBeInViewport()
})

test("Control says what each verb and signal does, and sends them through systemd", async ({
  page,
}) => {
  const mocks = await mockServices(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/processes/services/nginx.service?tab=control")

  const now = page.getByRole("list", { name: "Run it" })
  await expect(now).toContainText("Restart")
  await expect(now).toContainText("Reload configuration")
  await expect(now).toContainText("Freeze")
  const boot = page.getByRole("list", { name: "Startup" })
  await expect(boot).toContainText("Disable on boot")
  await expect(boot).toContainText("Mask")
  await expect(boot).toContainText("Reload unit files")

  // A hang-up to nginx is handled — it reloads — read from its main process's masks.
  const signals = page.getByRole("list", { name: "Signals" })
  const hup = signals.locator("li").filter({ hasText: "SIGHUP" })
  await expect(hup).toContainText("handled")
  await hup.getByRole("button", { name: "Send SIGHUP to nginx.service" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Send" }).click()
  await expect
    .poll(() => mocks.bodies["nginx.service/kill"])
    .toEqual({
      signal: "SIGHUP",
      whom: "main",
    })

  // To every process in it, not only the main one.
  await page.getByRole("switch", { name: "Send to every process in it" }).click()
  await signals.getByRole("button", { name: "Send SIGUSR1 to nginx.service" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Send" }).click()
  await expect
    .poll(() => mocks.bodies["nginx.service/kill"])
    .toEqual({
      signal: "SIGUSR1",
      whom: "all",
    })

  // Limits, set through systemd until the next boot.
  const limits = page.getByRole("form", { name: "Resource limits" })
  await limits.getByLabel("Memory").fill("512M")
  await limits.getByLabel("Processor, % of a core").fill("150")
  await limits.getByRole("switch", { name: "Keep after a reboot" }).click()
  await limits.getByRole("button", { name: "Set limits" }).click()
  await expect
    .poll(() => mocks.bodies["nginx.service/limits"])
    .toEqual({
      persistent: false,
      memoryMax: String(512 * 1024 * 1024),
      cpuQuota: "150%",
    })

  // Freezing asks first, then goes to its own route.
  await now.getByRole("button", { name: "Freeze" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Freeze" }).click()
  await expect.poll(() => mocks.actions).toContain("nginx.service/freeze")
})

test("before a second read, the table's foot says the shares are coming", async ({ page }) => {
  await mockServices(page, {
    ...SYSTEMD_LIST,
    ratesReady: false,
    units: UNITS.map((u) => ({ ...u, cpuReady: false })),
  })
  await page.goto("/processes/services")
  await expect(page.locator("[data-slot='panel-footer']")).toContainText(
    "processor shares arrive with the second read",
  )
})

for (const width of [1280, 1720]) {
  test(`looks right at ${width}`, async ({ page }) => {
    await mockServices(page)
    await page.setViewportSize({ width, height: 1000 })
    await page.goto("/processes/services")
    await page.waitForLoadState("networkidle")
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    )
    expect(overflow, `services scrolls sideways at ${width}`).toBe(false)
    await page.screenshot({ path: `test-results/services-${width}.png`, fullPage: true })
  })
}

for (const width of [390, 1440]) {
  test(`a pending start belongs to the one service at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const mocks = await mockServices(page)
    const release = Promise.withResolvers<void>()
    await page.route("**/api/v1/systemd/postgresql.service/start", async (route) => {
      await release.promise
      await route.fallback()
    })
    await page.goto("/processes/services")
    const row = page.locator("[data-workspace-item='postgresql.service']:visible")
    const start = row.getByRole("button", { name: "Start", exact: true })
    const pending = page.locator("[data-slot=pending-status]:visible")
    try {
      await start.click()
      await expect(pending).toHaveCount(1)
      await expect(row.locator("[data-slot=pending-status]")).toHaveText("Starting…")
    } finally {
      release.resolve()
    }
    await expect.poll(() => mocks.actions).toEqual(["postgresql.service/start"])
    await expect(pending).toHaveCount(0)
    await expect(start).toBeEnabled()
  })
}

test.describe("on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("environment files and the running process have separate press targets", async ({
    page,
  }) => {
    await mockServices(page)
    const path = "/etc/default/" + "long-name-".repeat(8) + "nginx"
    await page.route("**/api/v1/systemd/nginx.service", (route) =>
      route.fulfill({
        json: {
          ...NGINX_DETAIL,
          properties: {
            ...NGINX_DETAIL.properties,
            EnvironmentFiles: `${path}\n${NGINX_DETAIL.properties.EnvironmentFiles}`,
          },
        },
      }),
    )
    await page.goto("/processes/services/nginx.service?tab=environment")
    const long = page.getByRole("link", { name: path, exact: true })
    const file = page.getByRole("link", { name: "/etc/default/nginx", exact: true })
    const processLink = page.getByRole("link", { name: /Its main process's environment, PID 812/ })
    for (const link of [long, file, processLink]) {
      await link.scrollIntoViewIfNeeded()
      await expectPressBox(link)
    }
    await expect(long).toHaveAttribute("href", `/files?path=${encodeURIComponent(path)}`)
    expect(await long.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await expect(file).toHaveAttribute("href", "/files?path=%2Fetc%2Fdefault%2Fnginx")
    await expect(processLink).toHaveAttribute("href", "/processes/812?tab=environment")
    await file.focus()
    await page.keyboard.press("Tab")
    await expect(processLink).toBeFocused()
  })

  test("Start stays beside the failure and a named menu confirms the running unit", async ({
    page,
  }) => {
    const mocks = await mockServices(page)
    await page.goto("/processes/services")
    const failed = page.locator("li[data-workspace-item='postgresql.service']")
    await expect(failed.getByRole("button", { name: "Start", exact: true })).toBeVisible()
    const reason = failed.getByText("start limit hit · 12m ago")
    await expect(reason).toBeVisible()
    expect(
      await reason.evaluate((node) => {
        const line = node.parentElement!
        return line.scrollWidth <= line.clientWidth && line.scrollHeight <= line.clientHeight
      }),
    ).toBe(true)
    await page.getByPlaceholder("Name or description").fill("docker.service")
    const running = page.locator("li[data-workspace-item='docker.service']")
    await expect(running.getByRole("button", { name: /^(Restart|Stop)$/ })).toHaveCount(0)
    const more = running.getByRole("button", { name: "More actions for docker.service" })
    for (const action of ["Restart", "Stop"]) {
      await more.tap()
      await page.getByRole("menuitem", { name: action, exact: true }).tap()
      const dialog = page.getByRole("dialog", { name: `${action} unit` })
      await expect(dialog).toContainText("docker.service")
      expect(mocks.actions).toEqual([])
      await dialog
        .getByRole("button", { name: action === "Stop" ? action : "Cancel", exact: true })
        .tap()
      await expect(dialog).toBeHidden()
    }
    await expect.poll(() => mocks.actions).toEqual(["docker.service/stop"])
    await expect(page).toHaveURL(/\/processes\/services(\?|$)/)
  })

  test("Last run stacks the full Ended timestamp and keeps the journal in reach", async ({
    page,
  }) => {
    await mockServices(page)
    await page.goto("/processes/services/postgresql.service")
    await expect(page.getByText("Failed: start limit hit")).toBeVisible()
    const last = page.locator("dl").filter({ has: page.getByText("Ended", { exact: true }) })
    await expect(last.locator("dd").first()).toHaveText(/\d{4}.*\d\d:\d\d:\d\d/)
    expect(
      await last.evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(" ").length),
    ).toBe(1)
    const ended = last.locator("div").first()
    for (const text of [ended.locator("dt"), ended.locator("dd")]) {
      expect(await text.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
    }
    await page.getByRole("button", { name: "Read its journal" }).first().tap()
    await expect(page).toHaveURL(/\?tab=journal$/)
  })

  test("nothing scrolls sideways and every row's verbs are reachable", async ({ page }) => {
    await mockServices(page)
    await page.goto("/processes/services")
    await page.waitForLoadState("networkidle")
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    )
    expect(overflow).toBe(false)
    const hidden = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>("li button"))
        .filter((el) => parseFloat(getComputedStyle(el).opacity) < 0.1)
        .map((el) => el.getAttribute("aria-label") ?? el.outerHTML.slice(0, 120)),
    )
    expect(hidden).toEqual([])
  })

  test("a unit's page is one pane, and no view of it scrolls sideways", async ({ page }) => {
    await mockServices(page)
    await page.goto("/processes/services/nginx.service")
    await expect(page.locator("[data-slot='host-identity']")).toContainText("nginx")
    // No rail on a phone: the page is the one pane, with the way back.
    await expect(page.getByRole("navigation", { name: "Services" })).toBeHidden()
    await expect(page.getByRole("link", { name: "Services" }).first()).toBeVisible()
    // Hidden facts still wrap under a one-line header. They must leave every
    // pixel of the picker directly below free to receive a tap.
    const picker = page.locator("[data-slot=page-view-picker]")
    await expect(picker).toBeVisible()
    await expectPressBox(picker)
    for (const tab of [
      "Overview",
      "Processes",
      "Dependencies",
      "Unit file",
      "Environment",
      "Limits and security",
      "Control",
    ]) {
      await choosePageView(page, new RegExp("^" + tab))
      await expect(picker).toContainText(tab)

      await stillFrame(page)
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      )
      expect(overflow, `${tab} scrolls sideways`).toBe(false)
    }
  })
})

test("only a stopped service can start while systemd is retrying another", async ({ page }) => {
  await mockServices(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/processes/services")
  const row = page.locator("[data-workspace-item='redis-server.service']")
  const failed = page.locator("[data-workspace-item='postgresql.service']")
  await expect(row).toContainText("systemd retry")
  for (const [width, enlarged] of [
    [1440, false],
    [430, false],
    [390, false],
    [360, false],
    [320, false],
    [1440, true],
  ] as const) {
    await page.setViewportSize({ width, height: 960 })
    if (enlarged) {
      await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    }
    const name = row.getByRole("button", { name: "redis-server.service", exact: true })
    await expect(name).toBeVisible()
    await name.scrollIntoViewIfNeeded()
    await expect
      .poll(() => name.evaluate((node) => node.scrollWidth - node.clientWidth))
      .toBeLessThanOrEqual(1)
    await expect(row.getByRole("button", { name: "Start", exact: true })).toHaveCount(0)
    await failed.scrollIntoViewIfNeeded()
    await expect(failed.getByRole("button", { name: "Start", exact: true })).toBeVisible()
  }
})

test("an unreadable unit file keeps its path and retry without being counted or copied", async ({
  page,
}) => {
  await mockServices(page)
  const path = "/usr/lib/systemd/system/nginx.service"
  let reads = 0
  await page.route("**/api/v1/systemd/nginx.service/files", (route) => {
    reads++
    if (reads > 1) return route.fallback()
    return route.fulfill({
      json: { files: [{ path, error: "No such file", size: 0, content: "" }] },
    })
  })
  await page.goto("/processes/services/nginx.service?tab=file")
  await expect(page.getByText("No such file")).toBeVisible()
  await expect(page.getByRole("link", { name: `Open ${path} in Files` })).toBeVisible()
  const copy = page.getByRole("button", { name: `Copy ${path}` })
  await expect(copy).toHaveCount(0)
  const tab = page.getByRole("tab", { name: /Unit file/ })
  await expect(tab).not.toContainText("2")
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(copy).toBeVisible()
  await expect(tab).toContainText("2")
  await expect(page.getByTestId("unit-file-text")).toHaveCount(2)
  await page.goto("/processes/services/postgresql.service?tab=file")
  await expect(page.getByText("The unit file is unavailable")).toBeVisible()
  await expect(
    page.getByText("/usr/lib/systemd/system/postgresql.service", { exact: true }),
  ).toBeVisible()
  await expect(page.getByTestId("unit-file-text")).toHaveCount(0)
})
