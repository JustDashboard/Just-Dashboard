import { expect, test, type Page } from "@playwright/test"
import { availability, json, mockProxy, mockShowcase, user, vhosts } from "./proxy-fixtures"
import { pendingNone } from "./fixtures/proxy/sites"
import { siteSpec } from "./fixtures/proxy/siteform"
import { changeRead, nextRound, slowly } from "./instant-fixture"
import { expectTextFits } from "./text-fit"
import { expectPressBox } from "./press-box"
import { expectPhoneScreen } from "./phone-screen"
import { risen } from "./risen"
import type { SiteRead } from "@/lib/proxy/types-siteform"

/**
 * The Sites list and what its verbs report back.
 *
 * Each of these was a way the page told an operator something that was not
 * true: an enable nginx could not load came back as "configuration failed
 * validation" and left the card saying disabled while the link poisoned every
 * later reload; a delete or disable whose reload failed said "completed"; a
 * ?site= link handed a read-only account the editable form; a link in
 * sites-enabled to nothing — which stops every reload — was not listed at
 * all; and the password-file warning promised an nginx that would not start.
 */

const [app, legacy] = vhosts

// Monaco loads from /monaco/vs on first use, which takes longer than the
// default expectation on a busy machine.
const editorLoad = { timeout: 20_000 }

const refusal = {
  error: {
    code: "invalid_config",
    message: 'unknown directive "foo" in /etc/nginx/sites-available/off.example.com:3',
    raw:
      'nginx: [emerg] unknown directive "foo" in /etc/nginx/sites-enabled/off.example.com:3\n' +
      "nginx: configuration file /etc/nginx/nginx.conf test failed",
  },
}

const brokenTest = {
  valid: false,
  command: "nginx -t",
  output:
    'nginx: [emerg] open() "/etc/nginx/sites-enabled/ghost" failed (2: No such file or directory) in /etc/nginx/nginx.conf:60\n' +
    "nginx: configuration file /etc/nginx/nginx.conf test failed",
  diagnostics: [
    {
      level: "emerg",
      message: 'open() "/etc/nginx/sites-enabled/ghost" failed (2: No such file or directory)',
      file: "/etc/nginx/nginx.conf",
      line: 60,
    },
  ],
  warnings: 0,
}
const brokenReason =
  'nginx -t failed: open() "/etc/nginx/sites-enabled/ghost" failed (2: No such file or directory) in /etc/nginx/nginx.conf:60'

const off = {
  ...legacy,
  name: "off.example.com",
  path: "/etc/nginx/sites-available/off.example.com",
  enabledPath: "/etc/nginx/sites-enabled/off.example.com",
  enabled: false,
  serverNames: ["off.example.com"],
}

/** Every place nginx reads a site from, as the listing now reports them. */
const layouts = [
  app,
  {
    ...legacy,
    name: "ghost",
    path: "",
    layout: "sites-enabled",
    enabledPath: "/etc/nginx/sites-enabled/ghost",
    enabled: false,
    broken: "dangling",
    linkTarget: "/etc/nginx/sites-available/gone",
    formEditable: false,
    serverNames: [],
    listen: [],
    upstreams: [],
  },
  {
    ...legacy,
    name: "renamed.example.com",
    path: "/etc/nginx/sites-available/renamed.example.com",
    enabledPath: "/etc/nginx/sites-enabled/renamed.example.com",
    enabled: false,
    broken: "stale",
    linkTarget: "/etc/nginx/sites-available/old.example.com",
    serverNames: ["renamed.example.com"],
    tls: true,
  },
  {
    ...legacy,
    name: "extra.conf",
    path: "/etc/nginx/conf.d/extra.conf",
    layout: "conf.d",
    enabledPath: undefined,
    formEditable: false,
    serverNames: ["extra.example.com"],
    tls: true,
  },
  {
    ...legacy,
    name: "copied-in",
    path: "/etc/nginx/sites-enabled/copied-in",
    layout: "sites-enabled",
    enabledPath: undefined,
    formEditable: false,
    serverNames: ["copied.example.com"],
    tls: true,
  },
]

/** A copy in sites-enabled under the site's name: nginx serves that, not this file. */
const copied = {
  ...legacy,
  name: "copied.example.com",
  path: "/etc/nginx/sites-available/copied.example.com",
  enabledPath: "/etc/nginx/sites-enabled/copied.example.com",
  enabled: false,
  broken: "stale",
  serverNames: ["copied.example.com"],
}

/** A site file linked in from an application's repository, outside the nginx directory. */
const outside = {
  ...legacy,
  name: "outside.example.com",
  path: "/etc/nginx/sites-available/outside.example.com",
  enabledPath: "/etc/nginx/sites-enabled/outside.example.com",
  enabled: true,
  formEditable: false,
  resolvesTo: "/srv/app/deploy/nginx.conf",
  serverNames: ["outside.example.com"],
}

/** The same, kept in conf.d: nginx reads it, and the delete, which stays inside the directory, would not find it. */
const outsideConfd = {
  ...outside,
  name: "outside.conf",
  path: "/etc/nginx/conf.d/outside.conf",
  layout: "conf.d",
  enabledPath: undefined,
  resolvesTo: "/srv/app/deploy/conf.d.conf",
  serverNames: ["confd.outside.example.com"],
}

/** Served through a numbered link under another name, the way 00-default -> default is. */
const numbered = {
  ...app,
  name: "default",
  path: "/etc/nginx/sites-available/default",
  enabledPath: "/etc/nginx/sites-enabled/default",
  enabled: true,
  linkedAs: ["00-default"],
  serverNames: ["_"],
}

/** A deployment's route, written by the environment its name carries. */
const owned = {
  ...app,
  name: "just-dashboard-env-7.conf",
  path: "/etc/nginx/sites-available/just-dashboard-env-7.conf",
  enabledPath: "/etc/nginx/sites-enabled/just-dashboard-env-7.conf",
  serverNames: ["shop.example.com"],
  upstreams: ["http://127.0.0.1:4100"],
  accessLog: "/var/log/nginx/just-dashboard-env-7.conf.access.log",
  errorLog: "/var/log/nginx/just-dashboard-env-7.conf.error.log",
  owner: { projectId: 3, environmentId: 7, project: "shop", environment: "production" },
}

/** The same, left behind by an environment that was archived. */
const leftBehind = {
  ...owned,
  name: "just-dashboard-env-9.conf",
  path: "/etc/nginx/sites-available/just-dashboard-env-9.conf",
  enabledPath: "/etc/nginx/sites-enabled/just-dashboard-env-9.conf",
  serverNames: ["pr-12.shop.example.com"],
  owner: { projectId: 3, environmentId: 9, project: "shop", environment: "pr-12", archived: true },
}

/** The distribution's default site, disabled as most hosts have it and unchanged. */
const stock = {
  ...legacy,
  name: "default",
  path: "/etc/nginx/sites-available/default",
  enabledPath: "/etc/nginx/sites-enabled/default",
  enabled: false,
  serverNames: ["_"],
  listen: ["80 default_server", "[::]:80 default_server"],
  upstreams: [],
  package: "nginx-common",
  accessLog: "/var/log/nginx/access.log",
  errorLog: "/var/log/nginx/error.log",
}

/** A site behind an upstream block, saying what else it does. */
const featured = {
  ...app,
  name: "pool.example.com",
  path: "/etc/nginx/sites-available/pool.example.com",
  enabledPath: "/etc/nginx/sites-enabled/pool.example.com",
  serverNames: ["pool.example.com"],
  upstreams: ["http://app_pool"],
  pools: [{ name: "app_pool", servers: ["10.0.0.2:8080", "10.0.0.3:8080"] }],
  features: ["auth", "allow", "ws", "h2", "maintenance"],
  accessLog: "/var/log/nginx/pool.access.log",
  errorLog: "/var/log/nginx/pool.error.log",
}

async function serveSites(page: Page, sites: unknown[]) {
  let reads = 0
  await page.route("**/api/v1/proxy/vhosts", (route) => {
    reads += 1
    return json(route, sites)
  })
  return () => reads
}

const card = (page: Page, name: string) =>
  page.locator("[data-slot='choice-row']").filter({ has: page.getByText(name, { exact: true }) })

/**
 * What a site's row has no line for, on the site's own page: what its link
 * or its owner makes of it, and what it does besides naming and listening.
 */
const about = (page: Page) => page.locator("[data-slot='site-about']")

/** The line the page opens on: the host's facts and, beside its name, the verdict. */
const identity = (page: Page) => page.locator("[data-slot='host-identity']")

async function openMenu(page: Page, name: string) {
  await page.getByRole("button", { name: `More actions for ${name}` }).click()
  return page.getByRole("menu")
}

test("at 200% text every site keeps an operable name, selection box and menu", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockProxy(page, { included: true })
  await serveSites(page, [app, off])
  await page.goto("/proxy/sites")
  await page.addStyleTag({ content: "html{font-size:32px !important}" })
  const search = page.getByLabel("Search sites")
  await expect(search).toBeVisible()
  await risen(page)
  await search.click({ trial: true })
  for (const name of ["app.example.com", "off.example.com"]) {
    const row = card(page, name)
    const link = row.getByRole("link", { name: `Open ${name}` })
    await link.evaluate((el) => el.scrollIntoView({ block: "center" }))
    await expectTextFits(row.getByText(name, { exact: true }))
    await expect(link).toBeInViewport({ ratio: 1 })
    await link.click({ trial: true })
    for (const control of [
      row.getByRole("checkbox", { name: `Select ${name}` }),
      row.getByRole("button", { name: `More actions for ${name}` }),
    ]) {
      await expect(control).toBeInViewport({ ratio: 1 })
      await control.click({ trial: true })
    }
    await link.focus()
    await expect(link).toBeFocused()
  }
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/proxy\/sites\/off\.example\.com$/)
})

test("an enable nginx refuses says why, shows nginx's output, and leaves the site off", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const reads = await serveSites(page, [app, off])
  let posted: unknown
  await page.route("**/api/v1/proxy/vhosts/off.example.com/enabled", (route) => {
    posted = route.request().postDataJSON()
    return route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify(refusal),
    })
  })
  await page.goto("/proxy/sites")
  await expect(card(page, "off.example.com").getByText("disabled", { exact: true })).toBeVisible()
  const before = reads()

  await (await openMenu(page, "off.example.com")).getByRole("menuitem", { name: "Enable" }).click()

  const toast = page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "Could not enable off.example.com" })
  await expect(toast).toContainText(
    'Unknown directive "foo" in /etc/nginx/sites-available/off.example.com:3',
  )
  expect(posted).toEqual({ enabled: true, reload: true })
  await toast.getByRole("button", { name: "Show nginx output" }).click()
  const output = page.getByRole("dialog", { name: "nginx output — off.example.com" })
  await expect(output).toContainText("configuration file /etc/nginx/nginx.conf test failed")
  await expect(toast).toHaveCount(0)
  await expect(output.locator(":focus")).toHaveCount(1)
  await expect(output.getByRole("button", { name: "Copy output" })).toBeVisible()
  for (const key of ["Tab", "Shift+Tab", "Shift+Tab", "Tab"]) {
    await page.keyboard.press(key)
    await expect(output.locator(":focus")).toHaveCount(1)
  }
  await page.keyboard.press("Escape")
  await expect(
    card(page, "off.example.com").getByRole("link", { name: "Open off.example.com" }),
  ).toBeFocused()
  // The card is read again, and still says what nginx is doing.
  await expect.poll(reads).toBeGreaterThan(before)
  await expect(card(page, "off.example.com").getByText("disabled", { exact: true })).toBeVisible()
})

test("a switch that landed but did not reload says so instead of 'completed'", async ({ page }) => {
  await mockProxy(page, { included: true })
  await serveSites(page, [app, off])
  await page.route("**/api/v1/proxy/vhosts/*/enabled", (route) => {
    const { enabled } = route.request().postDataJSON()
    const name = enabled ? "off.example.com" : "app.example.com"
    return json(route, {
      name,
      enabled,
      reloaded: false,
      reloadError: brokenReason,
      reload: { validation: brokenTest, reloaded: false, output: "" },
    })
  })
  await page.goto("/proxy/sites")

  await (await openMenu(page, "app.example.com")).getByRole("menuitem", { name: "Disable" }).click()
  const confirm = page.getByRole("dialog", { name: "Disable app.example.com" })
  await confirm.getByRole("button", { name: "Disable and reload" }).click()
  await expect(confirm).toHaveCount(0)
  const disabled = page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "app.example.com disabled, not reloaded" })
  await expect(disabled).toContainText(
    "If nginx is running, it still serves it until a reload succeeds.",
  )
  await expect(disabled).toContainText(brokenReason)
  await expect(page.getByText("Disable app.example.com completed")).toHaveCount(0)

  await (await openMenu(page, "off.example.com")).getByRole("menuitem", { name: "Enable" }).click()
  const enabled = page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "off.example.com enabled, not reloaded" })
  await expect(enabled).toContainText("It is not serving until nginx reloads.")
  await enabled.getByRole("button", { name: "Show nginx output" }).click()
  await expect(page.getByRole("dialog", { name: "nginx output — off.example.com" })).toContainText(
    "test failed",
  )
})

test("a switch keeps its card busy until the list is read again, then says what nginx serves", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  let enabled = false
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/proxy/vhosts", async (route) => {
    // The read after the switch is held, so the page has only the answer.
    if (enabled) await held
    return json(route, [app, { ...off, enabled }])
  })
  await page.route("**/api/v1/proxy/vhosts/off.example.com/enabled", (route) => {
    enabled = true
    return json(route, {
      name: "off.example.com",
      enabled: true,
      reloaded: true,
      reload: { validation: { ...brokenTest, valid: true }, reloaded: true, output: "" },
    })
  })
  await page.goto("/proxy/sites")
  const site = card(page, "off.example.com")
  await expect(site.getByText("disabled", { exact: true })).toBeVisible()

  await (await openMenu(page, "off.example.com")).getByRole("menuitem", { name: "Enable" }).click()
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "off.example.com enabled" }),
  ).toBeVisible()
  // Answered, but not yet read back: the card must not fall back to the
  // state from before the switch.
  await expect(site.getByText("Enabling…", { exact: true })).toBeVisible()
  await expect(site.getByText("disabled", { exact: true })).toHaveCount(0)

  release()
  await expect(site.getByText("serving", { exact: true })).toBeVisible()
  await expect(site.getByText("Enabling…", { exact: true })).toHaveCount(0)
})

/** What `nginx -s reload` prints when there is no nginx to signal. */
const noPidFile = 'nginx: [error] open() "/run/nginx.pid" failed (2: No such file or directory)'
const notRunning = {
  reloaded: false,
  reloadError: `reload failed: ${noPidFile}`,
  reload: { validation: { ...brokenTest, valid: true }, reloaded: false, output: noPidFile },
}

/** systemd's reading of an engine's unit, as GET /systemd/{name} answers it. */
function engineUnit(activeState: string, mainPid?: number, name = "nginx.service") {
  return {
    unit: {
      name,
      description: "A high performance web server",
      loadState: "loaded",
      activeState,
      subState: activeState === "active" ? "running" : activeState === "failed" ? "failed" : "dead",
      unitFileState: "enabled",
      enabled: true,
      ...(mainPid ? { mainPid, activeSince: Math.floor(Date.now() / 1000) - 600 } : {}),
    },
    properties: {},
  }
}

/** Serves nginx's unit as `set` last left it, so a test can stop or start nginx. */
async function serveUnit(page: Page, initial: unknown) {
  let current = initial
  await page.route("**/api/v1/systemd/nginx.service", (route) => json(route, current))
  return (next: unknown) => {
    current = next
  }
}

const reloadedOk = {
  reloaded: true,
  reload: { validation: { ...brokenTest, valid: true }, reloaded: true, output: "" },
}

test("a change with no nginx running says so, not that nginx keeps serving", async ({ page }) => {
  await mockProxy(page, { included: true })
  await serveUnit(page, engineUnit("inactive"))
  await serveSites(page, [layouts[1], app, legacy, off])
  await page.route("**/api/v1/proxy/vhosts/*/enabled", (route) => {
    const { enabled } = route.request().postDataJSON()
    return json(route, {
      name: enabled ? "off.example.com" : "app.example.com",
      enabled,
      ...notRunning,
    })
  })
  await page.route("**/api/v1/proxy/vhosts/ghost/link", (route) =>
    json(route, { name: "ghost", enabled: false, ...notRunning }),
  )
  await page.route("**/api/v1/proxy/sites/*", (route) =>
    route.request().method() === "DELETE"
      ? json(route, { name: "legacy.example.com", ...notRunning })
      : route.fallback(),
  )
  await page.goto("/proxy/sites")
  const toast = (title: string) => page.locator("[data-sonner-toast]").filter({ hasText: title })

  await (await openMenu(page, "app.example.com")).getByRole("menuitem", { name: "Disable" }).click()
  await page.getByRole("button", { name: "Disable and reload" }).click()
  const disabled = toast("app.example.com disabled; nginx is not running")
  await expect(disabled).toContainText("nginx starts without it.")
  await expect(disabled).not.toContainText(/serving|serves|not reloaded/)
  await disabled.getByRole("button", { name: "Show nginx output" }).click()
  const output = page.getByRole("dialog", { name: "nginx output — app.example.com" })
  await expect(output).toContainText(noPidFile)
  await page.keyboard.press("Escape")
  await expect(output).toHaveCount(0)

  await (await openMenu(page, "off.example.com")).getByRole("menuitem", { name: "Enable" }).click()
  await expect(toast("off.example.com enabled; nginx is not running")).toContainText(
    "It serves once nginx starts.",
  )

  await (await openMenu(page, "ghost")).getByRole("menuitem", { name: "Remove link" }).click()
  await page.getByRole("button", { name: "Remove and reload" }).click()
  const removed = toast("sites-enabled/ghost removed; nginx is not running")
  await expect(removed).toContainText("nginx starts without it.")
  await expect(removed).not.toContainText("configuration from before")

  await (
    await openMenu(page, "legacy.example.com")
  )
    .getByRole("menuitem", { name: "Delete" })
    .click()
  await page.getByRole("button", { name: "Delete and reload" }).click()
  const deleted = toast("legacy.example.com deleted; nginx is not running")
  await expect(deleted).toContainText("nginx starts without it.")
  await expect(deleted).not.toContainText(/serving|serves/)
  await expect(page.getByText("Delete legacy.example.com completed")).toHaveCount(0)
})

test("with nginx stopped no nginx site reads serving, and the page says why", async ({ page }) => {
  await mockProxy(page, { included: true })
  const setUnit = await serveUnit(page, engineUnit("inactive"))
  const confd = layouts[3]
  const shop = vhosts[2]
  const state = { off: false, app: true }
  await page.route("**/api/v1/proxy/vhosts", (route) =>
    json(route, [{ ...app, enabled: state.app }, { ...off, enabled: state.off }, confd, shop]),
  )
  await page.route("**/api/v1/proxy/vhosts/off.example.com/enabled", (route) => {
    state.off = true
    return json(route, { name: "off.example.com", enabled: true, ...notRunning })
  })
  await page.route("**/api/v1/proxy/vhosts/app.example.com/enabled", (route) => {
    state.app = false
    return json(route, { name: "app.example.com", enabled: false, ...reloadedOk })
  })
  await page.goto("/proxy/sites")

  const stopped = page.getByText(
    "systemd reports nginx.service inactive (dead), so no nginx site below is served until it starts.",
  )
  await expect(page.getByText("nginx is not running", { exact: true })).toBeVisible()
  await expect(stopped).toBeVisible()
  await expect(page.getByRole("link", { name: "Start it from the Overview" })).toHaveAttribute(
    "href",
    "/proxy",
  )
  await expect(card(page, "app.example.com").getByText("enabled", { exact: true })).toBeVisible()
  await expect(card(page, "extra.conf").getByText("enabled", { exact: true })).toBeVisible()
  await expect(card(page, "extra.conf").getByText("always on", { exact: true })).toHaveCount(0)
  await expect(card(page, "off.example.com").getByText("disabled", { exact: true })).toBeVisible()
  // The Docker ingress is a container of its own, which nginx stopping does not touch.
  await expect(
    card(page, "just-dashboard-shop").getByText("serving", { exact: true }),
  ).toBeVisible()
  await expect(
    page.locator("[data-slot='choice-row']").getByText("serving", { exact: true }),
  ).toHaveCount(1)
  await expect(page.getByRole("list", { name: "Enabled" })).toBeVisible()
  await expect(page.getByRole("list", { name: "Serving" })).toHaveCount(0)

  // An enable with nginx stopped lands, and the card says enabled, not serving.
  await (await openMenu(page, "off.example.com")).getByRole("menuitem", { name: "Enable" }).click()
  await expect(
    page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "off.example.com enabled; nginx is not running" }),
  ).toContainText("It serves once nginx starts.")
  const turnedOn = card(page, "off.example.com")
  await expect(turnedOn.getByText("enabled", { exact: true })).toBeVisible()
  await expect(turnedOn.getByText("serving", { exact: true })).toHaveCount(0)
  // Only the Docker Caddy route serves while nginx is stopped.
  await expect(identity(page)).toContainText("1 serving")
  await expect(stopped).toBeVisible()

  // nginx is started, and the next verb's read of systemd finds it running:
  // it read the configuration as it is now.
  setUnit(engineUnit("active", 812))
  await (await openMenu(page, "app.example.com")).getByRole("menuitem", { name: "Disable" }).click()
  await page.getByRole("button", { name: "Disable and reload" }).click()
  await expect(page.getByText("app.example.com disabled", { exact: true })).toBeVisible()
  await expect(turnedOn.getByText("serving", { exact: true })).toBeVisible()
  await expect(card(page, "extra.conf").getByText("always on", { exact: true })).toBeVisible()
  await expect(page.getByText("nginx is not running", { exact: true })).toHaveCount(0)
  await expect(page.getByRole("list", { name: "Serving" })).toBeVisible()
})

test("a reader sees nginx is not running, without the way to start it", async ({ page }) => {
  await mockProxy(page, { included: true })
  await serveUnit(page, engineUnit("failed"))
  await serveSites(page, [app, legacy])
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/proxy/sites")
  await expect(
    page.getByText(
      "systemd reports nginx.service failed, so no nginx site below is served until it starts.",
    ),
  ).toBeVisible()
  await expect(page.getByRole("link", { name: "Start it from the Overview" })).toHaveCount(0)
  await expect(card(page, "legacy.example.com").getByText("enabled", { exact: true })).toBeVisible()
  await expect(identity(page)).toContainText("0 serving")
})

test("a reload that finds no pid file while systemd has nginx up says it did not reload", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await serveUnit(page, engineUnit("active", 812))
  let enabled = false
  await page.route("**/api/v1/proxy/vhosts", (route) => json(route, [app, { ...off, enabled }]))
  await page.route("**/api/v1/proxy/vhosts/off.example.com/enabled", (route) => {
    enabled = true
    return json(route, { name: "off.example.com", enabled: true, ...notRunning })
  })
  await page.goto("/proxy/sites")
  await (await openMenu(page, "off.example.com")).getByRole("menuitem", { name: "Enable" }).click()
  // Up, with its pid file gone: nginx serves what it had, out of the reload's reach.
  const said = page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "off.example.com enabled, not reloaded" })
  await expect(said).toContainText("It is not serving until nginx reloads.")
  await expect(said).toContainText(noPidFile)
  await expect(page.getByText("nginx is not running")).toHaveCount(0)
  await expect(
    card(page, "off.example.com").getByText("enabled, not reloaded", { exact: true }),
  ).toBeVisible()
  await expect(card(page, "app.example.com").getByText("serving", { exact: true })).toBeVisible()
})

test("where nginx has no unit, a reload that found none says nginx is not running until one goes through", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await serveUnit(page, {
    unit: { ...engineUnit("inactive").unit, loadState: "not-found", activeState: "inactive" },
    properties: {},
  })
  const state = { off: false, app: true }
  await page.route("**/api/v1/proxy/vhosts", (route) =>
    json(route, [{ ...app, enabled: state.app }, { ...off, enabled: state.off }, legacy]),
  )
  await page.route("**/api/v1/proxy/vhosts/off.example.com/enabled", (route) => {
    state.off = true
    return json(route, { name: "off.example.com", enabled: true, ...notRunning })
  })
  await page.route("**/api/v1/proxy/vhosts/app.example.com/enabled", (route) => {
    state.app = false
    return json(route, { name: "app.example.com", enabled: false, ...reloadedOk })
  })
  await page.goto("/proxy/sites")
  // No unit, no reading: the page claims nothing it has not been told.
  await expect(page.getByText("nginx is not running")).toHaveCount(0)
  await expect(card(page, "app.example.com").getByText("serving", { exact: true })).toBeVisible()

  await (await openMenu(page, "off.example.com")).getByRole("menuitem", { name: "Enable" }).click()
  await expect(page.getByText("off.example.com enabled; nginx is not running")).toBeVisible()
  await expect(
    page.getByText(
      "The last reload found no nginx process to signal, so no nginx site below is served until it starts.",
    ),
  ).toBeVisible()
  await expect(page.getByRole("link", { name: "Start it from the Overview" })).toHaveCount(0)
  await expect(card(page, "app.example.com").getByText("enabled", { exact: true })).toBeVisible()
  await expect(card(page, "off.example.com").getByText("enabled", { exact: true })).toBeVisible()
  await expect(
    page.locator("[data-slot='choice-row']").getByText("serving", { exact: true }),
  ).toHaveCount(0)

  await (await openMenu(page, "app.example.com")).getByRole("menuitem", { name: "Disable" }).click()
  await page.getByRole("button", { name: "Disable and reload" }).click()
  await expect(page.getByText("app.example.com disabled", { exact: true })).toBeVisible()
  await expect(page.getByText("nginx is not running", { exact: true })).toHaveCount(0)
  await expect(card(page, "off.example.com").getByText("serving", { exact: true })).toBeVisible()
})

test("with Caddy's unit stopped, its Caddyfile sites do not read serving", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/status", (route) =>
    json(route, {
      ...availability,
      nginx: false,
      nginxVersion: "",
      caddy: true,
      caddyVersion: "v2.8.4",
    }),
  )
  await page.route("**/api/v1/systemd/caddy.service", (route) =>
    json(route, engineUnit("failed", undefined, "caddy.service")),
  )
  await serveSites(page, [
    {
      ...vhosts[2],
      name: "shop.example.com",
      path: "/etc/caddy/Caddyfile",
      serverNames: ["shop.example.com"],
      upstreams: ["http://127.0.0.1:3000"],
    },
  ])
  await page.goto("/proxy/sites")
  await expect(page.getByText("Caddy is not running", { exact: true })).toBeVisible()
  await expect(identity(page)).toContainText("No Caddy site is served")
  await expect(
    page.getByText(
      "systemd reports caddy.service failed, so no Caddy site below is served until it starts.",
    ),
  ).toBeVisible()
  const shop = card(page, "shop.example.com")
  await expect(shop.getByText("enabled", { exact: true })).toBeVisible()
  await expect(shop.getByText("serving", { exact: true })).toHaveCount(0)
})

test("a switch whose list could not be read again does not show the state from before", async ({
  page,
}, testInfo) => {
  // At phone width: the notice carries the server's words, which can be long.
  await page.setViewportSize({ width: 390, height: 1000 })
  await mockProxy(page, { included: true })
  let enabled = false
  let failing = false
  await page.route("**/api/v1/proxy/vhosts", (route) =>
    failing
      ? route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "unavailable",
              message:
                "backend restarting: /var/lib/just-dashboard/run/just-dashboard-backend.sock is not accepting connections",
              retryable: true,
            },
          }),
        })
      : json(route, [app, { ...off, enabled }]),
  )
  await page.route("**/api/v1/proxy/vhosts/off.example.com/enabled", (route) => {
    enabled = true
    failing = true
    return json(route, {
      name: "off.example.com",
      enabled: true,
      reloaded: true,
      reload: { validation: { ...brokenTest, valid: true }, reloaded: true, output: "" },
    })
  })
  await page.goto("/proxy/sites")
  const site = card(page, "off.example.com")
  await expect(site.getByText("disabled", { exact: true })).toBeVisible()
  await expect(page.getByText("Could not read the sites again")).toHaveCount(0)

  await (await openMenu(page, "off.example.com")).getByRole("menuitem", { name: "Enable" }).click()
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "off.example.com enabled" }),
  ).toBeVisible()
  // The read after the switch failed: the page says so, and the card does
  // not fall back to the rows from before the change.
  const notice = page.getByRole("alert").filter({ hasText: "Could not read the sites again" })
  await expect(notice).toContainText("backend restarting")
  await expect(notice).toContainText("from the last read, and may be out of date")
  await expect(site.getByText("not read back", { exact: true })).toBeVisible()
  await expect(site.getByText("disabled", { exact: true })).toHaveCount(0)
  await expect(site.getByText("Enabling…", { exact: true })).toHaveCount(0)
  // The other card was not changed by anything, and keeps its reading.
  await expect(card(page, "app.example.com").getByText("serving", { exact: true })).toBeVisible()
  expect(
    await page
      .locator("[data-slot='page']")
      .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  ).toBe(true)
  await page.screenshot({ path: testInfo.outputPath("sites-unread-390.png"), fullPage: true })

  failing = false
  await notice.getByRole("button", { name: "Try again" }).click()
  await expect(site.getByText("serving", { exact: true })).toBeVisible()
  await expect(page.getByText("Could not read the sites again")).toHaveCount(0)
  await expect(site.getByText("not read back", { exact: true })).toHaveCount(0)
})

/**
 * The list is read from nginx, a host Caddy and the Caddy container that
 * holds the public ports. The last can fail on a server where the first two
 * are fine, and the whole page was two words in a red box: "internal error",
 * with nothing to press.
 */
const ingressRefusal = {
  error: {
    code: "ingress_ambiguous",
    message: "Two public Caddy containers, and nothing says which is the ingress",
    reason: "Set JD_INGRESS_CONTAINER to the name of the one that serves this server's domains.",
    raw: "multiple public Caddy containers require an explicit ingress selection",
  },
}

for (const width of [1280, 390]) {
  test(`a first read the ingress lookup failed says why and can be asked again at ${width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 844 })
    await mockProxy(page, { included: true })
    let failing = true
    await page.route("**/api/v1/proxy/vhosts", (route) =>
      failing
        ? route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify(ingressRefusal),
          })
        : json(route, [app]),
    )
    await page.goto("/proxy/sites")
    // The page keeps its name over the block; it is not the block alone.
    await expect(page.getByRole("heading", { name: "Sites", exact: true })).toHaveCount(1)
    const block = page.getByRole("alert").filter({ hasText: "Could not read the sites" })
    await expect(block).toContainText(ingressRefusal.error.message)
    await expect(block).toContainText(ingressRefusal.error.reason)
    // The subsystem's words are one press away, never the headline.
    await expect(block.getByText(ingressRefusal.error.raw)).toBeHidden()
    await block.getByText("What the server said").click()
    await expect(block.getByText(ingressRefusal.error.raw)).toBeVisible()
    expect(
      await page
        .locator("[data-slot='page']")
        .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    ).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`sites-ingress-${width}.png`) })

    failing = false
    await block.getByRole("button", { name: "Try again" }).click()
    await expect(card(page, "app.example.com")).toBeVisible()
    await expect(page.getByText("Could not read the sites")).toHaveCount(0)
  })
}

test("a first read that failed with no reason still says what failed", async ({ page }) => {
  await mockProxy(page, { included: true })
  let failing = true
  await page.route("**/api/v1/proxy/vhosts", (route) =>
    failing
      ? route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "internal", message: "internal error", requestId: "4f2a9c" },
          }),
        })
      : json(route, [app]),
  )
  await page.goto("/proxy/sites")
  const block = page.getByRole("alert").filter({ hasText: "Could not read the sites" })
  await expect(block).toContainText("Internal error (request 4f2a9c)")
  await expect(block).toContainText("Its log has the cause on the line with that request id")
  await expect(block.getByText("What the server said")).toHaveCount(0)

  failing = false
  await block.getByRole("button", { name: "Try again" }).click()
  await expect(card(page, "app.example.com")).toBeVisible()
})

test.describe("reading server evidence on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("long output scrolls inside the disclosure and retry stays reachable at double text", async ({
    page,
  }) => {
    await mockProxy(page, { included: true })
    const raw = "upstream-" + "a".repeat(260) + "\nnext attempt".repeat(60)
    let failing = true
    await page.route("**/api/v1/proxy/vhosts", (route) =>
      failing
        ? route.fulfill({ status: 409, json: { error: { ...ingressRefusal.error, raw } } })
        : json(route, [app]),
    )
    await page.goto("/proxy/sites")
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"))
    const block = page.getByRole("alert").filter({ hasText: "Could not read the sites" })
    const summary = block.locator("summary")
    await summary.tap()
    expect(await summary.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(44)
    const output = block.locator("pre")
    await expect(output).toHaveText(raw)
    expect(await output.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await summary.press("Space")
    await expect(output).toBeHidden()
    await expect(summary).toBeFocused()
    await summary.press("Enter")
    await expect(output).toBeVisible()
    await summary.press("Tab")
    await expect(output).toBeFocused()
    await output.press("End")
    await expect.poll(() => output.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    await output.press("Tab")
    const again = block.getByRole("button", { name: "Try again" })
    await expect(again).toBeFocused()
    failing = false
    await again.tap()
    await expect(card(page, "app.example.com")).toBeVisible()
    await expect(block).toHaveCount(0)
  })
})

test("rows kept over a failed read carry the reason the server gave", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  let failing = false
  await page.route("**/api/v1/proxy/vhosts", (route) =>
    failing
      ? route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify(ingressRefusal),
        })
      : json(route, [app]),
  )
  await page.clock.install()
  await page.goto("/proxy/sites")
  await expect(card(page, "app.example.com")).toBeVisible()
  failing = true
  // The list is read again every thirty seconds.
  await page.clock.runFor(30_100)
  const notice = page.getByRole("alert").filter({ hasText: "Could not read the sites again" })
  await expect(notice).toContainText(ingressRefusal.error.reason)
  await notice.getByText("What the server said").click()
  await expect(notice.getByText(ingressRefusal.error.raw)).toBeVisible()
  // The rows stay, and the notice does not push the page sideways.
  await expect(card(page, "app.example.com")).toBeVisible()
  expect(
    await page
      .locator("[data-slot='page']")
      .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  ).toBe(true)
})

test("a disable another site needs is refused, says so, and leaves the site serving", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const reads = await serveSites(page, [app, legacy])
  await page.route("**/api/v1/proxy/vhosts/app.example.com/enabled", (route) =>
    route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "invalid_config",
          message:
            'nginx refuses the configuration without app.example.com: host not found in upstream "app_pool" in /etc/nginx/sites-available/legacy.example.com:7',
          raw:
            'nginx: [emerg] host not found in upstream "app_pool" in /etc/nginx/sites-enabled/legacy.example.com:7\n' +
            "nginx: configuration file /etc/nginx/nginx.conf test failed",
        },
      }),
    }),
  )
  await page.goto("/proxy/sites")
  const before = reads()

  await (await openMenu(page, "app.example.com")).getByRole("menuitem", { name: "Disable" }).click()
  const confirm = page.getByRole("dialog", { name: "Disable app.example.com" })
  await expect(confirm).toContainText("the link goes back and nothing changes")
  await confirm.getByRole("button", { name: "Disable and reload" }).click()
  await expect(confirm).toHaveCount(0)

  const refused = page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "Could not disable app.example.com" })
  await expect(refused).toContainText(
    "nginx refuses the configuration without app.example.com: host not found in upstream",
  )
  await expect(refused).toContainText("/etc/nginx/sites-available/legacy.example.com:7")
  await expect(page.getByText("Disable app.example.com completed")).toHaveCount(0)
  await expect.poll(reads).toBeGreaterThan(before)
  await expect(card(page, "app.example.com").getByText("serving", { exact: true })).toBeVisible()
})

test("a delete whose reload failed says a running nginx still serves the site", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const reads = await serveSites(page, [app, legacy])
  let reload = false
  await page.route("**/api/v1/proxy/sites/*", (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    const name = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop()!)
    return json(
      route,
      reload
        ? {
            name,
            reload: { validation: { ...brokenTest, valid: true }, reloaded: true, output: "" },
          }
        : {
            name,
            // What the delete handler answers when the test refused its reload.
            reloadError: "configuration failed validation",
            reload: { validation: brokenTest, reloaded: false, output: "" },
          },
    )
  })
  await page.goto("/proxy/sites")

  await (
    await openMenu(page, "legacy.example.com")
  )
    .getByRole("menuitem", { name: "Delete" })
    .click()
  await page.getByRole("button", { name: "Delete and reload" }).click()
  const toast = page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "legacy.example.com deleted, not reloaded" })
  await expect(toast).toContainText(
    "If nginx is running, it still serves it until a reload succeeds.",
  )
  await expect(toast).toContainText(brokenReason)
  await expect(page.getByText("Delete legacy.example.com completed")).toHaveCount(0)
  expect(reads()).toBeGreaterThan(1)

  reload = true
  await (await openMenu(page, "app.example.com")).getByRole("menuitem", { name: "Delete" }).click()
  await page.getByRole("button", { name: "Delete and reload" }).click()
  await expect(page.getByText("Delete app.example.com completed")).toBeVisible()
})

test("a ?site= link gives a reader the config viewer and an administrator the site's Settings", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const asked: string[] = []
  await page.route("**/api/v1/proxy/config?**", (route) => {
    asked.push("config")
    return json(route, { content: "server {\n    server_name app.example.com;\n}\n" })
  })
  await page.route("**/api/v1/proxy/sites/app.example.com", (route) => {
    asked.push("form")
    return route.fulfill({ status: 503, contentType: "application/json", body: "{}" })
  })
  await page.route("**/api/v1/proxy/sites/preview", (route) => {
    asked.push("preview")
    return route.fulfill({ status: 403, contentType: "application/json", body: "{}" })
  })
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/proxy/sites?site=app.example.com")
  const viewer = page.getByRole("dialog")
  await expect(viewer.locator(".monaco-editor .view-lines")).toContainText(
    "server_name app.example.com",
    editorLoad,
  )
  await expect(viewer.getByRole("button", { name: /^Save/ })).toHaveCount(0)
  expect(asked).toEqual(["config"])
  // The card opens the site's page, where a reader can view its file.
  await page.keyboard.press("Escape")
  await expect(viewer).toHaveCount(0)
  await card(page, "app.example.com").getByRole("link", { name: "Open app.example.com" }).click()
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com$/)
  await page.waitForLoadState("networkidle")
  await page.getByRole("button", { name: "View config" }).first().click()
  await expect(page.getByRole("dialog").locator(".monaco-editor .view-lines")).toContainText(
    "server_name",
    editorLoad,
  )

  // The form was a sheet over this list; it is the site's Settings now, and
  // the address that opened the sheet lands there.
  await page.unroute("**/api/v1/auth/session")
  asked.length = 0
  await page.goto("/proxy/sites?site=app.example.com")
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com\?tab=settings$/)
  await expect(page.getByRole("navigation", { name: "Parts of the settings" })).toBeVisible()
  await expect.poll(() => asked.includes("form")).toBe(true)
  expect(asked).not.toContain("config")
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("a copy in sites-enabled opens as the served copy and is never deleted", async ({ page }) => {
  await mockProxy(page, { included: true })
  await serveSites(page, [app, copied, layouts[2]])
  const read: string[] = []
  await page.route("**/api/v1/proxy/config?**", (route) => {
    const path = new URL(route.request().url()).searchParams.get("path") ?? ""
    read.push(path)
    return json(route, {
      content: path.includes("sites-enabled")
        ? "server {\n    return 200 'served copy';\n}\n"
        : "server {\n    return 204;\n}\n",
    })
  })
  await page.goto("/proxy/sites")

  const menu = await openMenu(page, "copied.example.com")
  await expect(menu.getByRole("menuitem", { name: "Served copy" })).toBeVisible()
  // The delete would take the copy nginx serves with no backup, and an
  // enable does not replace a file.
  await expect(menu.getByRole("menuitem", { name: /^(Delete|Enable|Disable)$/ })).toHaveCount(0)
  await menu.getByRole("menuitem", { name: "Served copy" }).click()
  const served = page.getByRole("dialog", { name: /sites-enabled\/copied\.example\.com/ })
  await expect(served.locator(".monaco-editor .view-lines")).toContainText(
    "served copy",
    editorLoad,
  )
  expect(read).toEqual(["/etc/nginx/sites-enabled/copied.example.com"])
  await page.keyboard.press("Escape")
  await expect(served).toHaveCount(0)

  // A link to another site is that site's: deleting this one would take it
  // out of nginx.
  const staleMenu = await openMenu(page, "renamed.example.com")
  await expect(staleMenu.getByRole("menuitem", { name: "Enable" })).toBeVisible()
  await expect(staleMenu.getByRole("menuitem", { name: "Delete" })).toHaveCount(0)
})

test("a site file kept outside the nginx directory keeps its switch", async ({ page }) => {
  await mockProxy(page, { included: true })
  await serveSites(page, [app, outside, outsideConfd])
  let posted: unknown
  await page.route("**/api/v1/proxy/vhosts/outside.example.com/enabled", (route) => {
    posted = route.request().postDataJSON()
    return json(route, {
      name: "outside.example.com",
      enabled: false,
      reloaded: true,
      reload: { validation: { ...brokenTest, valid: true }, reloaded: true, output: "" },
    })
  })
  await page.goto("/proxy/sites")

  const site = card(page, "outside.example.com")
  // Nothing to open that would only answer "outside the proxy configuration directory".
  const menu = await openMenu(page, "outside.example.com")
  await expect(
    menu.getByRole("menuitem", { name: /^(Raw config|View config|Edit|Delete|Duplicate)$/ }),
  ).toHaveCount(0)
  await menu.getByRole("menuitem", { name: "Disable" }).click()
  await page
    .getByRole("dialog", { name: "Disable outside.example.com" })
    .getByRole("button", { name: "Disable and reload" })
    .click()
  await expect(page.getByText("outside.example.com disabled", { exact: true })).toBeVisible()
  expect(posted).toEqual({ enabled: false, reload: true })

  // In conf.d there is no switch, and the delete could only answer "no such site".
  // Its row is titled by its domain, with the file on the mono line.
  await expect(card(page, "outside.conf")).toHaveCount(1)
  const confdMenu = await openMenu(page, "confd.outside.example.com")
  await expect(confdMenu.getByRole("menuitem", { name: "Open site" })).toBeVisible()
  await expect(
    confdMenu.getByRole("menuitem", { name: /^(Delete|Duplicate|Enable|Disable)$/ }),
  ).toHaveCount(0)
  await page.keyboard.press("Escape")

  // Why is on each one's page.
  await site.getByRole("link", { name: "Open outside.example.com" }).click()
  await expect(about(page)).toContainText(
    "sites-available/outside.example.com links to /srv/app/deploy/nginx.conf, outside the nginx directory, so this page does not open it.",
  )
  await page.goto("/proxy/sites/outside.conf")
  await expect(about(page)).toContainText(
    "conf.d/outside.conf links to /srv/app/deploy/conf.d.conf, outside the nginx directory",
  )
})

test("an enable that re-points a stale link asks first when it takes another file out of nginx", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  // sites-enabled/renamed.example.com -> old.example.com, its only way in.
  const stale = layouts[2]
  const old = {
    ...legacy,
    name: "old.example.com",
    path: "/etc/nginx/sites-available/old.example.com",
    enabledPath: "/etc/nginx/sites-enabled/old.example.com",
    enabled: true,
    linkedAs: ["renamed.example.com"],
    serverNames: ["old.example.com"],
  }
  const pointsOutside = {
    ...stale,
    name: "moved.example.com",
    path: "/etc/nginx/sites-available/moved.example.com",
    enabledPath: "/etc/nginx/sites-enabled/moved.example.com",
    linkTarget: "/srv/app/deploy/nginx.conf",
    serverNames: ["moved.example.com"],
  }
  const stillServed = {
    ...stale,
    name: "kept.example.com",
    path: "/etc/nginx/sites-available/kept.example.com",
    enabledPath: "/etc/nginx/sites-enabled/kept.example.com",
    linkTarget: "/etc/nginx/conf.d/kept.conf",
    targetServedElsewhere: true,
    serverNames: ["kept.example.com"],
  }
  await serveSites(page, [app, stale, old, pointsOutside, stillServed])
  const posted: string[] = []
  await page.route("**/api/v1/proxy/vhosts/*/enabled", (route) => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-2) ?? "")
    posted.push(name)
    return json(route, {
      name,
      enabled: true,
      reloaded: true,
      reload: { validation: { ...brokenTest, valid: true }, reloaded: true, output: "" },
    })
  })
  await page.goto("/proxy/sites")

  await (
    await openMenu(page, "renamed.example.com")
  )
    .getByRole("menuitem", { name: "Enable" })
    .click()
  const ask = page.getByRole("dialog", { name: "Enable renamed.example.com" })
  await expect(ask).toContainText(
    "sites-enabled/renamed.example.com is how nginx serves old.example.com now.",
  )
  await expect(ask).toContainText(
    "old.example.com stops serving once nginx reloads, until it is enabled under its own name.",
  )
  // Nothing is sent until the operator says so.
  await ask.getByRole("button", { name: "Cancel" }).click()
  await expect(ask).toHaveCount(0)
  expect(posted).toEqual([])

  await (
    await openMenu(page, "renamed.example.com")
  )
    .getByRole("menuitem", { name: "Enable" })
    .click()
  await page
    .getByRole("dialog", { name: "Enable renamed.example.com" })
    .getByRole("button", { name: "Enable and reload" })
    .click()
  await expect(page.getByText("renamed.example.com enabled", { exact: true })).toBeVisible()
  expect(posted).toEqual(["renamed.example.com"])

  // A file no listed site owns is named by its path.
  await (
    await openMenu(page, "moved.example.com")
  )
    .getByRole("menuitem", { name: "Enable" })
    .click()
  const moved = page.getByRole("dialog", { name: "Enable moved.example.com" })
  await expect(moved).toContainText(
    "sites-enabled/moved.example.com is how nginx serves /srv/app/deploy/nginx.conf now.",
  )
  await expect(moved).toContainText("nginx stops reading that file once it reloads")
  await page.keyboard.press("Escape")
  await expect(moved).toHaveCount(0)

  // Read through conf.d as well, the target loses nothing: no question.
  await (await openMenu(page, "kept.example.com")).getByRole("menuitem", { name: "Enable" }).click()
  await expect(page.getByText("kept.example.com enabled", { exact: true })).toBeVisible()
  await expect(page.getByRole("dialog", { name: "Enable kept.example.com" })).toHaveCount(0)
  expect(posted).toEqual(["renamed.example.com", "kept.example.com"])
})

test("a site served through a link under another name reads serving and names that link", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await serveSites(page, [numbered, legacy])
  await page.goto("/proxy/sites")

  const site = card(page, "default")
  await expect(site.getByText("serving", { exact: true })).toBeVisible()
  await expect(identity(page)).toContainText("2 serving")
  const menu = await openMenu(page, "default")
  // Deleting it would leave 00-default pointing at nothing.
  await expect(menu.getByRole("menuitem", { name: "Delete" })).toHaveCount(0)
  await menu.getByRole("menuitem", { name: "Disable" }).click()
  await expect(page.getByRole("dialog", { name: "Disable default" })).toContainText(
    "Disabling removes sites-enabled/00-default, which serves it under another name.",
  )
  await page.keyboard.press("Escape")

  // Its page names the link it is served through.
  await site.getByRole("link", { name: "Open default" }).click()
  await expect(about(page)).toContainText(
    "nginx serves this file through sites-enabled/00-default.",
  )

  await page.goto("/proxy")
  await expect(page.getByText("default is on disk but not serving")).toHaveCount(0)
})

test("the password-file warning says what nginx really does without the file", async ({ page }) => {
  await mockShowcase(page)
  await page.goto("/proxy/sites")
  await page.getByRole("button", { name: "More actions for staging" }).click()
  await page.getByRole("menuitem", { name: "Delete file" }).click()
  const confirm = page.getByRole("dialog", { name: "Delete staging" })
  await expect(confirm).toContainText(
    "nginx keeps running without it, and every login to that site is refused",
  )
  await expect(confirm).not.toContainText("stops nginx from starting")
})

test("a deployment's route leads to its deployment and is edited only after asking", async ({
  page,
}) => {
  // Two openings of the file viewer, each waiting on Monaco: 27s of a 30s
  // timeout on a machine at load 22.
  test.slow()
  await mockProxy(page, { included: true })
  await serveSites(page, [app, owned, leftBehind])
  const asked: string[] = []
  await page.route("**/api/v1/proxy/config?**", (route) => {
    asked.push("config")
    return json(route, { content: "server {\n    server_name shop.example.com;\n}\n" })
  })
  await page.route("**/api/v1/proxy/sites/just-dashboard-env-7.conf", (route) => {
    asked.push("form")
    const read: SiteRead = {
      spec: {
        ...siteSpec({
          name: "just-dashboard-env-7.conf",
          domains: ["shop.example.com"],
          upstream: "http://127.0.0.1:4100",
        }),
        kind: "proxy",
      },
      managed: true,
      content: "server {\n    server_name shop.example.com;\n}\n",
      digest: "shop-route-v1",
      warnings: [],
    }
    return json(route, read)
  })
  await page.goto("/proxy/sites")

  // Titled by the domain its visitors type; the file stays on its mono line.
  const shop = card(page, "just-dashboard-env-7.conf")
  await expect(shop.getByRole("link", { name: "Open shop.example.com" })).toBeVisible()
  await expect(shop).toContainText("shop · production")
  await expect(shop).not.toContainText("Managed by")
  const menu = await openMenu(page, "shop.example.com")
  await expect(menu.getByRole("menuitem", { name: "Open deployment" })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "View config" })).toBeVisible()
  await expect(
    menu.getByRole("menuitem", { name: /^(Edit|Delete|Disable|Duplicate)$/ }),
  ).toHaveCount(0)
  // Remove is there and held, so the menu says why instead of saying nothing.
  await expect(menu.getByRole("menuitem", { name: "Remove", exact: true })).toHaveAttribute(
    "aria-disabled",
    "true",
  )
  await expect(menu.getByRole("menuitem", { name: "Access log" })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "Error log" })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "Edit anyway" })).toBeVisible()
  await page.keyboard.press("Escape")

  // Its card opens the route page, where the file is read-only.
  await shop.getByRole("link", { name: "Open shop.example.com" }).click()
  await expect(page).toHaveURL(/\/proxy\/sites\/just-dashboard-env-7\.conf$/)
  await expect(page.getByRole("heading", { name: "shop.example.com" })).toBeVisible()
  // Why it is not removed here, and where it is.
  await expect(about(page)).toContainText("Written by shop on every deploy.")
  await expect(
    about(page).getByRole("link", { name: "Remove the domain in shop · Domains" }),
  ).toHaveAttribute("href", "/deploy/3/settings/domains")
  // The deployment is the page's command; the file is behind its menu.
  await expect(page.getByRole("button", { name: "Open deployment" })).toBeVisible()
  await page.getByRole("button", { name: "More actions for shop.example.com" }).click()
  await page.getByRole("menuitem", { name: "View config" }).click()
  const viewer = page.getByRole("dialog")
  await expect(viewer.locator(".monaco-editor .view-lines")).toContainText(
    "server_name shop.example.com",
    editorLoad,
  )
  await expect(viewer.getByRole("button", { name: /^Save/ })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(viewer).toHaveCount(0)
  await page.goto("/proxy/sites")

  // So does the deployment's own link to it.
  await page.goto("/proxy/sites?site=just-dashboard-env-7.conf")
  await expect(page.getByRole("dialog").locator(".monaco-editor .view-lines")).toContainText(
    "server_name",
    editorLoad,
  )
  await expect(page.getByRole("dialog").getByRole("button", { name: /^Save/ })).toHaveCount(0)
  await page.keyboard.press("Escape")

  // Editing anyway says what the next deploy does, then opens the route's
  // Settings on the form rather than on the same question.
  await (
    await openMenu(page, "shop.example.com")
  )
    .getByRole("menuitem", { name: "Edit anyway" })
    .click()
  const confirm = page.getByRole("dialog", { name: "Edit shop.example.com anyway" })
  await expect(confirm).toContainText("shop writes this route on every deploy")
  await confirm.getByRole("button", { name: "Edit anyway" }).click()
  await expect(page).toHaveURL(/\/proxy\/sites\/just-dashboard-env-7\.conf\?tab=settings$/)
  await expect(page.getByRole("textbox", { name: "Domains" })).toHaveValue("shop.example.com")
  await expect(page.getByText(/anyway completed/)).toHaveCount(0)
  await expect(page.getByText("shop writes this route", { exact: true })).toHaveCount(0)
  expect(asked).toContain("form")
})

// Its own test: with the visits above it ran within seconds of its timeout
// on a busy machine.
test("an archived deployment's route is the operator's, and a live one's menu leads to its deployment", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await serveSites(page, [app, owned, leftBehind])
  // An archived environment deploys nothing: its route is the operator's.
  await page.goto("/proxy/sites")
  const left = card(page, "just-dashboard-env-9.conf")
  await expect(left).toContainText("Leftover · shop is archived")
  await expect(left.getByText("leftover", { exact: true })).toBeVisible()
  const leftMenu = await openMenu(page, "pr-12.shop.example.com")
  await expect(leftMenu.getByRole("menuitem", { name: "Edit", exact: true })).toBeVisible()
  await expect(leftMenu.getByRole("menuitem", { name: "Delete" })).toBeVisible()
  await page.keyboard.press("Escape")
  await page.goto("/proxy/sites/just-dashboard-env-9.conf")
  await expect(page.locator("[data-slot='site-origin']")).toContainText(
    "Left by shop, which is archived",
  )

  await page.goto("/proxy/sites")
  await (
    await openMenu(page, "shop.example.com")
  )
    .getByRole("menuitem", { name: "Open deployment" })
    .click()
  await expect(page).toHaveURL(/\/deploy\/3$/)
})

test("a reader sees who manages a route and reaches its deployment, and nothing to edit", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await serveSites(page, [owned])
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/proxy/sites")
  const shop = card(page, "just-dashboard-env-7.conf")
  await expect(shop).toContainText("shop · production")
  const menu = await openMenu(page, "shop.example.com")
  await expect(menu.getByRole("menuitem", { name: "Open deployment" })).toBeVisible()
  await expect(
    menu.getByRole("menuitem", { name: /anyway|Enable|Disable|Delete|Remove/ }),
  ).toHaveCount(0)
})

test("a Docker Caddy route its project left behind can be removed, and a live one cannot", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const ingress = {
    kind: "caddy",
    path: "",
    enabled: true,
    formEditable: false,
    listen: ["80", "443"],
    tls: true,
    modified: "",
    size: 0,
  }
  // Its project was deleted, so no environment names it.
  const orphan = {
    ...ingress,
    name: "just-dashboard-env-211.conf",
    serverNames: ["lampino.example.com"],
    upstreams: ["http://10.0.0.4:3000"],
  }
  const live = {
    ...ingress,
    name: "just-dashboard-env-175.conf",
    serverNames: ["shop.example.com"],
    upstreams: ["http://10.0.0.3:3000"],
    owner: { projectId: 3, environmentId: 175, project: "shop", environment: "production" },
  }
  const sites: unknown[] = [orphan, live]
  await page.route("**/api/v1/proxy/vhosts", (route) => json(route, sites))
  let removed: string | undefined
  await page.route("**/api/v1/proxy/vhosts/*/deployment-route", (route) => {
    removed = `${route.request().method()} ${new URL(route.request().url()).pathname}`
    sites.splice(0, 1)
    return json(route, { name: orphan.name, certificates: ["lampino.example.com"] })
  })
  await page.goto("/proxy/sites")

  // The leftover reads as one, under its domain, and leads the list; the
  // live route reads as its deployment and as serving.
  const rows = page.locator("[data-slot='choice-row']")
  await expect(rows.first()).toContainText("lampino.example.com")
  await expect(card(page, orphan.name).getByText("leftover", { exact: true })).toBeVisible()
  await expect(card(page, orphan.name)).toContainText("Leftover · its deployment was deleted")
  await expect(card(page, orphan.name).getByText("serving", { exact: true })).toHaveCount(0)
  await expect(card(page, live.name).getByText("serving", { exact: true })).toBeVisible()
  await expect(page.getByText("Docker Caddy ingress")).toHaveCount(0)

  await expect(
    (await openMenu(page, "shop.example.com")).getByRole("menuitem", { name: "Remove route" }),
  ).toHaveCount(0)
  await page.keyboard.press("Escape")

  await (
    await openMenu(page, "lampino.example.com")
  )
    .getByRole("menuitem", { name: "Remove route" })
    .click()
  const confirm = page.getByRole("dialog", { name: "Remove lampino.example.com" })
  await expect(confirm).toContainText("The deployment that wrote this route is gone.")
  await expect(confirm).toContainText("lampino.example.com stops answering")
  await confirm.getByRole("button", { name: "Remove route" }).click()
  await expect
    .poll(() => removed)
    .toBe(`DELETE /api/v1/proxy/vhosts/${orphan.name}/deployment-route`)
  await expect(page.getByText("lampino.example.com removed")).toBeVisible()
  await expect(page.getByText(/completed/)).toHaveCount(0)
  await expect(card(page, orphan.name)).toHaveCount(0)
})

test("removing a broken link asks again when its file has come back", async ({ page }) => {
  await mockProxy(page, { included: true })
  await serveSites(page, layouts)
  const removed: string[] = []
  await page.route("**/api/v1/proxy/vhosts/ghost/link", (route) => {
    removed.push(route.request().method())
    return json(route, { name: "ghost", enabled: false, ...notRunning })
  })
  await page.goto("/proxy/sites")
  await (await openMenu(page, "ghost")).getByRole("menuitem", { name: "Remove link" }).click()
  const question = page.getByRole("dialog", { name: "Remove sites-enabled/ghost" })
  const press = question.getByRole("button", { name: "Remove and reload" })
  await expect(question).toContainText("which is missing")
  await slowly(press).toBeEnabled()

  ;(
    await changeRead(page, "/proxy/vhosts", (sites) => {
      const ghost = sites.find(({ name }: { name: string }) => name === "ghost")
      delete ghost.broken
      Object.assign(ghost, { enabled: true, path: "/srv/app/site.conf" })
    })
  )()
  await nextRound(page)
  // Taking a site down is another question, and is not under the press that was meant for the first.
  await slowly(question).toContainText("nginx stops reading")
  await expect(question).not.toContainText("which is missing")
  await expect(question.getByRole("status")).toContainText("This is not what was asked at first")
  await expect(press).toBeDisabled()
  expect(removed).toEqual([])
  await question.getByRole("button", { name: "I have read it" }).click()
  await press.click()
  await expect.poll(() => removed).toEqual(["DELETE"])
})

test("Remove all takes the routes that are still left over, and counts only those", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const sites = [
    liveRoute,
    leftoverRoute(450, "jellyfin.example.com"),
    leftoverRoute(451, "wiki.example.com"),
  ]
  await serveSites(page, sites)
  const removed: string[] = []
  await page.route("**/api/v1/proxy/vhosts/*/deployment-route", (route) => {
    const name = new URL(route.request().url()).pathname.split("/").at(-2) ?? ""
    removed.push(name)
    return json(route, { name, certificates: [] })
  })
  await page.goto("/proxy/sites")
  await page.getByRole("button", { name: "Review leftover routes" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Remove all" }).click()
  const question = page.getByRole("dialog", { name: /^Remove/ })
  await expect(question).toContainText("jellyfin.example.com, wiki.example.com")
  // One of them belongs to a deployment again, and another is left over that nobody asked about.
  ;(
    await changeRead(page, "/proxy/vhosts", (now) => {
      now[1].owner = liveRoute.owner
      now.push(leftoverRoute(452, "later.example.com"))
    })
  )()
  await nextRound(page)
  await slowly(question).not.toContainText("jellyfin.example.com")
  await expect(question).toContainText("wiki.example.com")
  await expect(question).not.toContainText("later.example.com")
  await question.getByRole("button", { name: /^Remove/ }).click()
  await expect.poll(() => removed).toEqual(["just-dashboard-env-451.conf"])
})

test("a broken site link remains removable from its inventory", async ({ page }) => {
  await mockProxy(page, { included: true })
  await serveSites(page, layouts)
  let removed: string | undefined
  await page.route("**/api/v1/proxy/vhosts/ghost/link", (route) => {
    removed = route.request().method()
    return json(route, {
      name: "ghost",
      enabled: false,
      reloaded: true,
      reload: { validation: { ...brokenTest, valid: true }, reloaded: true, output: "" },
    })
  })
  await page.goto("/proxy/sites?site=ghost")

  const confirm = page.getByRole("dialog", { name: "Remove sites-enabled/ghost" })
  await expect(confirm).toContainText("Removing it is what lets nginx load its configuration again")
  await confirm.getByRole("button", { name: "Cancel" }).click()
  await expect(confirm).toHaveCount(0)
  await expect(page).toHaveURL(/\/proxy\/sites$/)
  expect(removed).toBeUndefined()

  await page.goto("/proxy/sites?site=ghost")
  await confirm.getByRole("button", { name: "Remove and reload" }).click()
  await expect(page.getByText("sites-enabled/ghost removed", { exact: true })).toBeVisible()
  expect(removed).toBe("DELETE")
  await expect(confirm).toHaveCount(0)
  await expect(page).toHaveURL(/\/proxy\/sites$/)

  // A reader has nothing to take out.
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/proxy/sites?site=ghost")
  await expect(card(page, "ghost")).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("a row names the servers behind its upstream block and the logs it writes, and its page what it does", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await serveSites(page, [featured, { ...legacy, accessLog: undefined, errorLog: undefined }])
  await page.goto("/proxy/sites")
  const pool = card(page, "pool.example.com")
  await expect(pool).toContainText("http://app_pool (10.0.0.2:8080, 10.0.0.3:8080)")

  const plain = await openMenu(page, "legacy.example.com")
  await expect(plain.getByRole("menuitem", { name: /^(Access|Error) log$/ })).toHaveCount(0)
  await page.keyboard.press("Escape")

  await page.getByLabel("Search sites").fill("10.0.0.3")
  await expect(page.locator("[data-slot='choice-row']")).toHaveCount(1)
  await expect(card(page, "pool.example.com")).toBeVisible()

  const menu = await openMenu(page, "pool.example.com")
  await expect(menu.getByRole("menuitem", { name: "Error log" })).toBeVisible()
  await menu.getByRole("menuitem", { name: "Access log" }).click()
  await expect(page).toHaveURL(/\/logs\?source=%2Fvar%2Flog%2Fnginx%2Fpool\.access\.log$/)

  // What it does besides naming and listening is on its page, one word each.
  await page.goto("/proxy/sites/pool.example.com")
  for (const word of ["password", "IP-restricted", "WebSockets", "HTTP/2", "maintenance"]) {
    await expect(about(page).getByText(word, { exact: true })).toBeVisible()
  }
})

test.describe("Sites by touch", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("site selection and the actions menu have separate press areas", async ({ page }) => {
    await mockProxy(page, { included: true })
    await serveSites(page, [app])
    await page.goto("/proxy/sites")
    const row = card(page, app.name)
    const choice = row.getByRole("checkbox", { name: `Select ${app.name}` })
    const actions = row.getByRole("button", { name: `More actions for ${app.name}` })
    await expectPressBox(actions)
    await expect(choice).toBeHidden()

    await page.setViewportSize({ width: 844, height: 390 })
    await row.scrollIntoViewIfNeeded()
    await expectPressBox(choice)
    await expectPressBox(actions)
    await choice.tap()
    await expect(choice).toBeChecked()
    await expect(page.getByRole("menu")).toHaveCount(0)
    await actions.tap()
    await expect(page.getByRole("menu")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(choice).toBeChecked()
    await expect(page).toHaveURL(/\/proxy\/sites$/)
  })
})

for (const width of [390, 1280]) {
  test(`every kind of entry fits the sites list at ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    await mockProxy(page, { included: true })
    await serveSites(page, [
      ...layouts,
      copied,
      outside,
      numbered,
      owned,
      leftBehind,
      stock,
      featured,
    ])
    await page.goto("/proxy/sites")
    await expect(card(page, "ghost")).toBeVisible()
    await risen(page)
    // A link to nothing, a stale link, a deployment's route, a site with
    // every feature and one with none: each is one line, and one height.
    const rows = page.getByRole("region", { name: "Sites" }).locator("[data-slot='choice-row']")
    const boxes = await rows.evaluateAll((items) =>
      items.map((item) => item.getBoundingClientRect()).map(({ top, height }) => ({ top, height })),
    )
    expect(boxes).toHaveLength(12)
    expect(new Set(boxes.map((box) => box.height)).size).toBe(1)
    expect(boxes[0].height).toBeLessThanOrEqual(64)
    // No card of sites stands at the head of the page.
    await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)
    expect(
      await page
        .locator("[data-slot='page']")
        .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    ).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`sites-${width}.png`), fullPage: true })
  })
}

/** What nginx has not loaded: the site file behind app's link edited, and off taken out. */
const fiveMinutesAgo = new Date(Date.now() - 300_000).toISOString()
const appEdited = {
  path: "/etc/nginx/sites-enabled/app.example.com",
  site: "app.example.com",
  layout: "sites-available",
  change: "changed",
  modified: fiveMinutesAgo,
}
const offTakenOut = {
  path: "/etc/nginx/sites-enabled/off.example.com",
  site: "off.example.com",
  layout: "sites-available",
  change: "removed",
}
const newerLoad = {
  ...pendingNone,
  generation: "1088-510000",
  lastReload: new Date().toISOString(),
}

/**
 * Serves GET /proxy/pending from `answer`, which is handed each request's
 * ?after=, and returns every ?after= the page sent.
 */
async function servePending(
  page: Page,
  answer: (after: string | null) => unknown | Promise<unknown>,
) {
  const afters: (string | null)[] = []
  await page.route("**/api/v1/proxy/pending**", async (route) => {
    const after = new URL(route.request().url()).searchParams.get("after")
    afters.push(after)
    return json(route, await answer(after))
  })
  return afters
}

async function reviewPending(page: Page) {
  await page.getByRole("button", { name: "Review nginx changes" }).click()
  const dialog = page.getByRole("dialog", { name: /on disk (is|are) not live yet/ })
  await expect(dialog).toBeVisible()
  return dialog
}

test("a reload nginx does not take keeps the strip and says nginx kept what it had", async ({
  page,
}) => {
  // The fixture records its load time when the worker imports it. Read the
  // refusal one hour later even if that worker has run other proxy tests.
  const checkedAt = Date.parse(pendingNone.lastReload) + 3_600_000
  await page.clock.setFixedTime(new Date(checkedAt))
  await mockProxy(page, { included: true })
  await serveSites(page, [app])
  // nginx never moves on from the load it had: a port another process
  // holds fails in the master, after `nginx -s reload` has exited 0.
  const afters = await servePending(page, () => ({
    ...pendingNone,
    files: [{ ...appEdited, modified: new Date(checkedAt - 300_000).toISOString() }],
  }))
  await page.route("**/api/v1/proxy/reload", (route) => json(route, reloadedOk.reload))
  await page.goto("/proxy/sites")
  const strip = await reviewPending(page)
  await strip.getByRole("button", { name: "Reload nginx" }).click()
  const kept = page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "nginx kept the configuration it had" })
  await expect(kept).toContainText(
    /The reload was sent, but nginx is still running what it loaded 1h( \d+[ms])? ago\./,
  )
  await expect(kept).toContainText("Its error log says why")
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "nginx reloaded" }),
  ).toHaveCount(0)
  expect(afters).toContain(pendingNone.generation)
  await expect(page.getByRole("status").filter({ hasText: "1 change pending" })).toBeVisible()
  await expect(
    card(page, "app.example.com").getByText("saved, not live", { exact: true }),
  ).toBeVisible()
})

test("a configuration nginx refuses is named, with no Reload to press, and a refused reload says why", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await serveSites(page, [app, off])
  const problem = 'unknown directive "foo" in /etc/nginx/sites-available/app.example.com:3'
  let broken = true
  await servePending(page, () =>
    broken
      ? { ...pendingNone, problem, files: [appEdited] }
      : { ...pendingNone, files: [appEdited] },
  )
  await page.route("**/api/v1/proxy/test", (route) => json(route, brokenTest))
  await page.route("**/api/v1/proxy/reload", (route) =>
    route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "invalid_config", message: refusal.error.raw } }),
    }),
  )
  await page.goto("/proxy/sites")
  await expect(page.getByText("1 change · reload blocked")).toBeVisible()
  const strip = await reviewPending(page)
  await expect(strip).toContainText("Fix the configuration before reloading")
  await expect(strip).toContainText(problem)
  await expect(strip.getByRole("button", { name: "Reload nginx" })).toHaveCount(0)
  await strip.getByRole("button", { name: "Test config" }).click()
  const refused = page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "nginx refuses the configuration on disk" })
  await expect(refused).toContainText(
    'open() "/etc/nginx/sites-enabled/ghost" failed (2: No such file or directory) in /etc/nginx/nginx.conf:60',
  )
  await refused.getByRole("button", { name: "Show nginx output" }).press("Enter")
  const output = page.getByRole("dialog", { name: "nginx output — nginx -t" })
  await expect(output).toContainText("configuration file /etc/nginx/nginx.conf test failed")
  await expect(refused).toHaveCount(0)
  await expect(output.locator(":focus")).toHaveCount(1)
  await output.getByRole("button", { name: "Test again" }).click()
  await expect(refused).toBeVisible()
  await refused.getByRole("button", { name: "Show nginx output" }).click()
  await expect(output.locator(":focus")).toHaveCount(1)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: "Review nginx changes" })).toBeFocused()

  // Passing again as far as the page last read, and refused on the reload.
  broken = false
  await page.reload()
  await reviewPending(page)
  await strip.getByRole("button", { name: "Reload nginx" }).click()
  const turnedAway = page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "nginx refused the reload" })
  await expect(turnedAway).toContainText(
    'unknown directive "foo" in /etc/nginx/sites-enabled/off.example.com:3',
  )
  await expect(turnedAway).not.toContainText("nginx: [emerg]")
  await expect(page.getByRole("status").filter({ hasText: "1 change pending" })).toBeVisible()
})

test("a reader sees what nginx has not loaded, without Test or Reload", async ({ page }) => {
  await mockProxy(page, { included: true })
  await serveSites(page, [app, off])
  await servePending(page, () => ({ ...pendingNone, files: [appEdited] }))
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/proxy/sites")
  const strip = await reviewPending(page)
  await expect(strip).toContainText(/sites-enabled\/app\.example\.com saved \d+m( \d+s)? ago/)
  await expect(strip.getByRole("button", { name: /Test config|Reload nginx/ })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(
    card(page, "app.example.com").getByText("saved, not live", { exact: true }),
  ).toBeVisible()
})

test("a switch that reloaded holds its card until nginx is read again after the reload", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  let enabled = false
  await page.route("**/api/v1/proxy/vhosts", (route) => json(route, [app, { ...off, enabled }]))
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const afters = await servePending(page, async (after) => {
    if (after) {
      await held
      return newerLoad
    }
    return pendingNone
  })
  await page.route("**/api/v1/proxy/vhosts/off.example.com/enabled", (route) => {
    enabled = true
    return json(route, { name: "off.example.com", enabled: true, ...reloadedOk })
  })
  await page.goto("/proxy/sites")
  const site = card(page, "off.example.com")
  await (await openMenu(page, "off.example.com")).getByRole("menuitem", { name: "Enable" }).click()
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "off.example.com enabled" }),
  ).toBeVisible()
  // The list is read again at once; what nginx loaded waits on the reload.
  await expect.poll(() => afters.includes(pendingNone.generation)).toBe(true)
  await expect(site.getByText("Enabling…", { exact: true })).toBeVisible()
  release()
  await expect(site.getByText("serving", { exact: true })).toBeVisible()
  await expect(site.getByText("Enabling…", { exact: true })).toHaveCount(0)
})

test("nothing is called not live where no running nginx reads the configuration", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await serveSites(page, [app, off])
  const answer: { current: unknown } = {
    current: { running: false, reason: "no running nginx reads /etc/nginx/nginx.conf", files: [] },
  }
  await servePending(page, () => answer.current)
  await page.goto("/proxy/sites")
  await expect(card(page, "app.example.com").getByText("serving", { exact: true })).toBeVisible()
  await expect(page.getByText(/not live/)).toHaveCount(0)

  // With systemd reporting nginx stopped, the page says that instead.
  answer.current = { ...pendingNone, files: [appEdited] }
  await serveUnit(page, engineUnit("inactive"))
  await page.reload()
  await expect(page.getByText("nginx is not running")).toBeVisible()
  await expect(page.getByText(/not live/)).toHaveCount(0)
})

test("a long list of changes folds and fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await serveSites(page, [app])
  const files = Array.from({ length: 8 }, (_, i) => ({
    path: `/etc/nginx/conf.d/a-rather-long-configuration-file-name-number-${i}.conf`,
    site: `a-rather-long-configuration-file-name-number-${i}.conf`,
    layout: "conf.d",
    change: "changed",
    modified: fiveMinutesAgo,
  }))
  await servePending(page, () => ({ ...pendingNone, files }))
  await page.goto("/proxy/sites")
  const strip = await reviewPending(page)
  await expect(strip).toContainText("8 changes on disk are not live yet")
  await expect(
    strip.getByRole("list", { name: "Changes not live" }).getByRole("listitem"),
  ).toHaveCount(5)
  const more = strip.getByRole("button", { name: "3 more" })
  await more.click()
  await expect(
    strip.getByRole("list", { name: "More changes not live" }).getByRole("listitem"),
  ).toHaveCount(3)
  const overflow = await strip.evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  await expect(strip.getByRole("button", { name: "Reload nginx" })).toBeInViewport()
})

test("a switch whose reload nginx did not take says so after its own toast", async ({ page }) => {
  await mockProxy(page, { included: true })
  let enabled = false
  await page.route("**/api/v1/proxy/vhosts", (route) => json(route, [app, { ...off, enabled }]))
  const linked = { ...offTakenOut, change: "added", modified: new Date().toISOString() }
  // nginx is still on the load from before the switch's reload.
  const afters = await servePending(page, () =>
    enabled ? { ...pendingNone, files: [linked] } : pendingNone,
  )
  await page.route("**/api/v1/proxy/vhosts/off.example.com/enabled", (route) => {
    enabled = true
    return json(route, { name: "off.example.com", enabled: true, ...reloadedOk })
  })
  await page.goto("/proxy/sites")
  await (await openMenu(page, "off.example.com")).getByRole("menuitem", { name: "Enable" }).click()
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "off.example.com enabled" }),
  ).toBeVisible()
  const kept = page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "nginx kept the configuration it had" })
  await expect(kept).toContainText("The reload was sent, but nginx is still running what it loaded")
  expect(afters).toContain(pendingNone.generation)
  const site = card(page, "off.example.com")
  await expect(site.getByText("enabled, not live", { exact: true })).toBeVisible()
  await expect(await reviewPending(page)).toContainText(
    /sites-enabled\/off\.example\.com linked (just now|\d+s ago)/,
  )
})

test("a save that did not reload is read at once, and one that did waits for nginx's load", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await serveSites(page, [app])
  await page.route("**/api/v1/proxy/config?**", (route) => json(route, { content: "server {}\n" }))
  let saves = 0
  let reloaded = false
  await page.route("**/api/v1/proxy/config", (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    saves += 1
    reloaded = Boolean(route.request().postDataJSON().reload)
    return json(route, { ...brokenTest, valid: true, output: "syntax is ok", diagnostics: [] })
  })
  // A read that names a load waits for a newer one, and gives up only after
  // a while when none comes; the page must not ask that of a save that sent
  // no reload.
  const afters = await servePending(page, async (after) => {
    if (after) await new Promise((resolve) => setTimeout(resolve, reloaded ? 200 : 8_000))
    if (reloaded) return newerLoad
    return saves > 0 ? { ...pendingNone, files: [appEdited] } : pendingNone
  })
  await page.goto("/proxy/sites")
  const site = card(page, "app.example.com")
  await expect(site.getByText("serving", { exact: true })).toBeVisible()

  await (
    await openMenu(page, "app.example.com")
  )
    .getByRole("menuitem", { name: "Raw config" })
    .click()
  const sheet = page.getByRole("dialog")
  const lines = sheet.locator(".monaco-editor .view-lines")
  await expect(lines).toContainText("server", editorLoad)
  await lines.click()
  await page.keyboard.press("End")
  await page.keyboard.type("# saved")
  const before = afters.length
  await sheet.getByRole("button", { name: "Save only" }).click()
  await sheet.getByRole("button", { name: "Save only" }).click()
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: /^Saved$/ })).toBeVisible()
  await expect(site.getByText("saved, not live", { exact: true })).toBeVisible({ timeout: 4_000 })
  expect(afters.slice(before)).toContain(null)
  expect(afters.slice(before)).not.toContain(pendingNone.generation)

  await lines.click()
  await page.keyboard.press("End")
  await page.keyboard.type(" and reloaded")
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "Saved and reloaded" }),
  ).toBeVisible()
  await expect.poll(() => afters.includes(pendingNone.generation)).toBe(true)
  await expect(site.getByText("serving", { exact: true })).toBeVisible()
})

test("the identity line does not call a disabled site nginx still serves not serving", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await serveSites(page, [app, off])
  const answer: { current: unknown } = { current: { ...pendingNone, files: [offTakenOut] } }
  await servePending(page, () => answer.current)
  await page.goto("/proxy/sites")
  await expect(
    card(page, "off.example.com").getByText("disabled, not live", { exact: true }),
  ).toBeVisible()
  await expect(
    identity(page).getByText("1 still served until nginx reloads", { exact: true }),
  ).toBeVisible()
  const overflow = await page
    .locator("[data-slot='page']")
    .evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)

  answer.current = pendingNone
  await page.reload()
  await expect(card(page, "off.example.com").getByText("disabled", { exact: true })).toBeVisible()
  await expect(identity(page)).toContainText("1 disabled")
  await expect(page.getByText(/still served until nginx reloads/)).toHaveCount(0)
})

for (const width of [1280, 390]) {
  test(`the list's line is in one place while the sites load and once they have at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockProxy(page, { included: true })
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/proxy/vhosts", async (route) => {
      await held
      await json(route, [app, legacy])
    })
    await page.goto("/proxy/sites")
    await expect(identity(page)).toContainText("Reading the sites")
    await risen(page)
    const loading = await identity(page).boundingBox()
    release()
    await expect(identity(page)).toContainText("2 sites")
    await risen(page)
    const loaded = await identity(page).boundingBox()
    expect(loaded!.y).toBe(loading!.y)
    expect(loaded!.x).toBe(loading!.x)
    // The waiting line has the server's own name, so on a phone too it takes
    // as many rows as the line that lands.
    expect(loaded!.height).toBeCloseTo(loading!.height, 0)
  })
}

test("the list's commands are New site on its line and the rest behind the menu", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/sites")
  const line = identity(page)
  await expect(line).toHaveAttribute("data-layout", "project")
  await expect(line.getByRole("button", { name: "New site", exact: true })).toBeVisible()
  await line.getByRole("button", { name: "More site actions" }).click()
  await expect(page.getByRole("menuitem")).toHaveText(["Import", "Export all"])
  await page.getByRole("menuitem", { name: "Import" }).click()
  await expect(page.getByRole("dialog", { name: /Import/ })).toBeVisible()
})

test("Edit on a row is the site's Settings, and a copy opens the new-site flow", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/sites")
  await (
    await openMenu(page, "legacy.example.com")
  )
    .getByRole("menuitem", { name: "Duplicate" })
    .click()
  await expect(page).toHaveURL(/\/proxy\/new\?copy=legacy\.example\.com$/)
  const copy = page.locator('[data-register="flow"]')
  await expect(copy.getByText("New site from legacy.example.com")).toBeVisible()
  await copy.getByRole("button", { name: "Continue" }).click()
  await expect(copy.getByLabel("Send it to")).toHaveValue("http://127.0.0.1:8080")
  await expect(copy.getByRole("textbox", { name: "Domains" })).toHaveValue("")
  await copy.getByRole("link", { name: "Sites", exact: true }).click()
  await expect(copy).toBeHidden()

  await (
    await openMenu(page, "legacy.example.com")
  )
    .getByRole("menuitem", { name: "Edit", exact: true })
    .click()
  await expect(page).toHaveURL(/\/proxy\/sites\/legacy\.example\.com\?tab=settings$/)
  await expect(page.getByRole("textbox", { name: "Domains" })).toHaveValue("legacy.example.com")
})

/** A route on the Docker Caddy ingress, which has no file on the host. */
const ingressRoute = {
  kind: "caddy",
  path: "",
  enabled: true,
  formEditable: false,
  listen: ["80", "443"],
  tls: true,
  modified: "",
  size: 0,
}
const leftoverRoute = (id: number, domain: string) => ({
  ...ingressRoute,
  name: `just-dashboard-env-${id}.conf`,
  serverNames: [domain],
  upstreams: [`http://10.0.0.${id % 250}:3000`],
})
const liveRoute = {
  ...leftoverRoute(175, "shop.example.com"),
  owner: { projectId: 3, environmentId: 175, project: "shop", environment: "production" },
}

for (const width of [360, 390, 430, 1440]) {
  test(`both site warnings leave the first three rows in view at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockProxy(page, { included: true })
    await serveSites(page, [app, legacy, liveRoute, leftoverRoute(450, "jellyfin.example.com")])
    await servePending(page, () => ({ ...pendingNone, files: [appEdited] }))
    const mutations: string[] = []
    page.on("request", (request) => {
      if (request.method() !== "GET" && /\/proxy\/(test|reload|vhosts)/.test(request.url())) {
        mutations.push(request.method())
      }
    })
    await page.goto("/proxy/sites")
    const warnings = page.getByRole("list", { name: "Site warnings" })
    await expect(warnings.getByRole("listitem")).toHaveCount(2)
    await expect(warnings).toContainText("1 change pending")
    await expect(warnings).toContainText("1 leftover route still answers")
    const sites = page.getByRole("region", { name: "Sites", exact: true })
    await expect(sites.locator("[data-slot=choice-row]")).toHaveCount(4)
    await risen(page)
    await expect(sites.locator("[data-slot=choice-row]").nth(2)).toBeInViewport({ ratio: 1 })
    await expect(page.getByText("4 sites", { exact: true })).toHaveCount(1)
    await expect(page.getByText(/sites-enabled\/app.example.com saved/)).toHaveCount(0)
    const changes = await reviewPending(page)
    await expect(changes).toContainText("sites-enabled/app.example.com saved")
    await expect(changes.getByRole("button", { name: "Test config" })).toBeEnabled()
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "Review leftover routes" }).click()
    const routes = page.getByRole("dialog", { name: "1 leftover route" })
    await expect(routes).toContainText("jellyfin.example.com")
    await page.keyboard.press("Escape")
    expect(mutations).toEqual([])
    if (width < 640) {
      await page.getByRole("button", { name: "Filters", exact: true }).click()
      await expectPhoneScreen(
        page.getByRole("menu", { name: "Site filters" }),
        "destinations",
        width,
        844,
      )
      await page.getByRole("menuitemradio", { name: /Leftover/ }).click()
      await expect(sites.locator("[data-slot=choice-row]")).toHaveCount(1)
      await expect(sites).toContainText("1 of 4 sites")
      await page.getByRole("button", { name: "Filters", exact: true }).click()
      await page.getByRole("menuitemradio", { name: "Name", exact: true }).click()
      await expect(sites).toContainText("By name")
      await sites.getByRole("button", { name: "Reset" }).click()
      await expect(sites.locator("[data-slot=choice-row]")).toHaveCount(4)
    }
  })
}

test("the routes deleted deployments left are said over the list and removed together", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const sites: { name: string }[] = [
    app,
    liveRoute,
    leftoverRoute(450, "jellyfin.example.com"),
    leftoverRoute(451, "wiki.example.com"),
    leftoverRoute(452, "held.example.com"),
  ]
  await page.route("**/api/v1/proxy/vhosts", (route) => json(route, sites))
  const calls: string[] = []
  await page.route("**/api/v1/proxy/vhosts/*/deployment-route", (route) => {
    const path = new URL(route.request().url()).pathname
    calls.push(`${route.request().method()} ${path}`)
    const name = decodeURIComponent(path.split("/").at(-2) ?? "")
    // One the engine would not let go: the rest are still removed.
    if (name === "just-dashboard-env-452.conf") {
      return route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "route_unmanaged", message: "The route was changed outside." },
        }),
      })
    }
    sites.splice(
      sites.findIndex((site) => site.name === name),
      1,
    )
    return json(route, { name, certificates: [] })
  })
  await page.goto("/proxy/sites")

  const notice = page.locator("[data-slot='site-leftovers']")
  await expect(notice).toContainText("3 leftover routes still answer")
  // Its chip holds exactly them.
  const chips = page.getByLabel("Filter sites")
  await expect(chips.getByRole("button", { name: /Leftover/ })).toContainText("3")

  await page.getByRole("button", { name: "Review leftover routes" }).click()
  const review = page.getByRole("dialog", { name: "3 leftover routes" })
  for (const name of ["jellyfin.example.com", "wiki.example.com", "held.example.com"]) {
    await expect(review.getByRole("link", { name })).toBeVisible()
  }
  await expect(review).not.toContainText("shop.example.com")
  expect(calls).toEqual([])
  await review.getByRole("button", { name: "Remove all" }).click()
  const confirm = page.getByRole("dialog", { name: "Remove 3 leftover routes" })
  // The confirmation names the domains that stop answering, and no live one.
  await expect(confirm).toContainText("jellyfin.example.com, wiki.example.com, held.example.com")
  await expect(confirm).not.toContainText("shop.example.com")
  expect(calls).toEqual([])
  await confirm.getByRole("button", { name: "Remove all" }).click()

  await expect
    .poll(() => calls)
    .toEqual([
      "DELETE /api/v1/proxy/vhosts/just-dashboard-env-450.conf/deployment-route",
      "DELETE /api/v1/proxy/vhosts/just-dashboard-env-451.conf/deployment-route",
      "DELETE /api/v1/proxy/vhosts/just-dashboard-env-452.conf/deployment-route",
    ])
  // One report for the run: how many are gone, and the one that is not, with why.
  await expect(page.getByText("2 routes removed, 1 could not be")).toBeVisible()
  await expect(page.getByText(/held\.example\.com: .*changed outside/)).toBeVisible()
  await expect(card(page, "jellyfin.example.com")).toHaveCount(0)
  await expect(card(page, "wiki.example.com")).toHaveCount(0)
  await expect(card(page, "shop.example.com")).toHaveCount(1)
  await expect(notice).toContainText("1 leftover route still answers")
})

test("a reader is told of leftover routes and offered nothing that removes them", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await serveSites(page, [app, leftoverRoute(450, "jellyfin.example.com")])
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/proxy/sites")
  const notice = page.locator("[data-slot='site-leftovers']")
  await expect(notice).toContainText("1 leftover route still answers")
  await page.getByRole("button", { name: "Review leftover routes" }).click()
  const review = page.getByRole("dialog", { name: "1 leftover route" })
  await expect(review).toContainText("jellyfin.example.com")
  await expect(review.getByRole("button", { name: /Remove/ })).toHaveCount(0)
})

test("?q= fills the list's search, and a site is found by its project", async ({ page }) => {
  await mockProxy(page, { included: true })
  await serveSites(page, [app, legacy, liveRoute, leftoverRoute(450, "jellyfin.example.com")])
  await page.goto("/proxy/sites?q=jellyfin.example.com")
  const search = page.getByLabel("Search sites")
  await expect(search).toHaveValue("jellyfin.example.com")
  await expect(page.locator("[data-slot='choice-row']")).toHaveCount(1)
  await expect(card(page, "jellyfin.example.com")).toHaveCount(1)
  // Taken off the address once read, so a reload does not undo what is typed next.
  await expect(page).toHaveURL(/\/proxy\/sites$/)

  // The project and the environment that deploy a route find it; so does its file.
  await search.fill("production")
  await expect(page.locator("[data-slot='choice-row']")).toHaveCount(1)
  await expect(card(page, "shop.example.com")).toHaveCount(1)
  await search.fill("env-175")
  await expect(card(page, "shop.example.com")).toHaveCount(1)
})

test("?site= for a route with no file opens the route's page", async ({ page }) => {
  await mockProxy(page, { included: true })
  await serveSites(page, [app, liveRoute])
  await page.goto(`/proxy/sites?site=${liveRoute.name}`)
  await expect(page).toHaveURL(/\/proxy\/sites\/just-dashboard-env-175\.conf$/)
  await expect(page.getByRole("heading", { name: "shop.example.com" })).toBeVisible()
})
