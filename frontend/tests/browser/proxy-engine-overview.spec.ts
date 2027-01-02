import { choosePageView } from "./page-views"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import { createHash } from "node:crypto"
import { expect, test, type Locator, type Page, type Route } from "@playwright/test"
import { availability, json, mockProxy, user, vhosts } from "./proxy-fixtures"
import {
  configFiles,
  journalSearch,
  longJournal,
  nginxUnit,
  passingTest,
} from "./fixtures/proxy/engine"
import { modules as streamModules } from "./fixtures/proxy/streams"
import { risen } from "./risen"

/**
 * The overview and the engine it drives, for the ways they told an operator
 * something untrue: a list of findings that read "all within limits" while
 * the sites could not be read, a blank page when the proxy status could not,
 * a Restart that took nginx down over a broken file, Test and Reload running
 * the host's caddy for a Docker ingress, and a Caddy "running as a container"
 * that had not been started yet.
 */

const configRevision = (content: string) => createHash("sha256").update(content).digest("hex")
const configRead = (content: string) => ({ content, revision: configRevision(content) })
const configContents = (path: string) =>
  `# ${path}\nserver {\n    listen 80;\n    server_name app.example.com;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\n`

function failWith(status: number, error: Record<string, unknown>) {
  return (route: Route) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ error }) })
}

/** What GET /proxy/config answers for a file removed since the list was read. */
const fileGone = failWith(404, {
  code: "not_found",
  message: "That file is not on disk.",
  reason:
    "It may have been removed or renamed since this page last loaded — by a site change, a deploy, or somebody in a shell.",
  raw: "open /etc/nginx/sites-available/app.example.com: no such file or directory",
  retryable: true,
})

async function mockStatus(page: Page, status: Record<string, unknown>) {
  await page.route("**/api/v1/proxy/status", (route) => json(route, status))
}

/**
 * A verb behind the `⋯` at the end of the engine's line, the menu left open
 * on it. The line has one command, as a project's header does; the config
 * test, the refresh and the service's other verbs are here.
 */
async function inMenu(page: Page, name: string | RegExp) {
  await page
    .locator("[data-slot='host-identity']")
    .getByRole("button", { name: /^More (nginx |Caddy )?actions$/ })
    .click()
  return page.getByRole("menuitem", { name })
}

/** Reads every source again. The verb's name carries the page's age after it. */
async function refreshAll(page: Page) {
  await (await inMenu(page, /^Refresh/)).click()
}

async function testConfig(page: Page) {
  await (await inMenu(page, "Test config")).click()
}

test("a source the overview cannot read is reported, never cleared", async ({ page }) => {
  await mockProxy(page, { included: true })
  let sitesFail = true
  await page.route("**/api/v1/proxy/vhosts", (route) =>
    sitesFail
      ? failWith(500, {
          code: "internal",
          message: "could not determine Docker ingress ownership",
        })(route)
      : json(route, vhosts),
  )
  await page.route(
    "**/api/v1/certificates/",
    failWith(500, { code: "internal", message: "internal error" }),
  )
  await page.goto("/proxy")

  // The list says what it could not see, and never the all-clear.
  await expect(page.getByText("Sites could not be read")).toHaveCount(0)
  await expect(page.getByText("Certificates could not be read")).toHaveCount(0)
  await expect(page.getByText(/all within limits/)).toHaveCount(0)
  // The engine line's facts say so rather than counting nothing, with the
  // reason for a pointer resting on the fact.
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("couldn't read sites")).toHaveAttribute(
    "title",
    "could not determine Docker ingress ownership",
  )
  await expect(identity.getByText("couldn't read certificates")).toBeVisible()
  await expect(identity.getByRole("link", { name: /^\d+ sites?,/ })).toHaveCount(0)
  // Routes and expiry show the failure, not an empty host.
  await expect(
    page.getByRole("alert").filter({ hasText: "could not determine Docker ingress ownership" }),
  ).toBeVisible()
  await expect(page.getByText("Nothing configured yet")).toHaveCount(0)
  await expect(page.getByText("No certificates were found on this host.")).toHaveCount(0)

  sitesFail = false
  await refreshAll(page)
  await expect(
    page.getByRole("list", { name: "Sites" }).locator("[data-slot='choice-row']"),
  ).toHaveCount(3)
  await expect(page.getByText("Sites could not be read")).toHaveCount(0)
  await expect(identity.getByRole("link", { name: "3 sites, 2 on TLS" })).toHaveAttribute(
    "href",
    "/proxy/sites",
  )
})

test("a source that fails after answering is not judged from its last answer", async ({ page }) => {
  await mockProxy(page, { included: true })
  let sitesFail = false
  await page.route("**/api/v1/proxy/vhosts", (route) =>
    sitesFail
      ? failWith(500, {
          code: "internal",
          message: "could not determine Docker ingress ownership",
        })(route)
      : json(route, vhosts),
  )
  await page.goto("/proxy")

  const identity = page.locator("[data-slot='host-identity']")
  const sitesFact = identity.getByRole("link", { name: "3 sites, 2 on TLS" })
  const plainText = page.getByText("legacy.example.com serves an application in plain text")
  await expect(plainText).toHaveCount(0)
  await expect(sitesFact).toBeVisible()

  // Reload reads the sites again, and this time they fail. The poll keeps its
  // last answer, and the page went on judging it: the old plain-text finding
  // and the old count stayed up beside "Sites could not be read".
  sitesFail = true
  await identity.getByRole("button", { name: "Reload" }).click()
  await expect(page.getByText("nginx reloaded")).toBeVisible()
  await expect(page.getByText("Sites could not be read")).toHaveCount(0)
  await expect(plainText).toHaveCount(0)
  await expect(identity.getByText("couldn't read sites")).toBeVisible()
  await expect(sitesFact).toHaveCount(0)
  // Nor are the cards drawn from the sites it last had.
  await expect(page.getByRole("list", { name: "Sites" })).toHaveCount(0)
  await expect(
    page.getByRole("alert").filter({ hasText: "could not determine Docker ingress ownership" }),
  ).toBeVisible()
})

test("the overview says why when the proxy status cannot be read", async ({ page }) => {
  await mockProxy(page, { included: true })
  let statusFails = true
  await page.route("**/api/v1/proxy/status", (route) =>
    statusFails
      ? failWith(503, {
          code: "unavailable",
          message: "The proxy status could not be read",
          retryable: true,
        })(route)
      : json(route, availability),
  )
  await page.goto("/proxy")

  // It rendered nothing at all.
  await expect(
    page.getByRole("alert").filter({ hasText: "The proxy status could not be read" }),
  ).toBeVisible()
  await expect(page.locator("[data-slot='host-identity']")).toHaveCount(0)

  statusFails = false
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(
    page.locator("[data-slot='host-identity']").getByText("1.26.3", { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole("alert").filter({ hasText: "The proxy status could not be read" }),
  ).toHaveCount(0)
})

/** What nginx 1.26 prints for a directive it does not know, and the test's reading of it. */
const brokenTest = {
  valid: false,
  output:
    'nginx: [emerg] unknown directive "frobnicate" in /etc/nginx/sites-enabled/app:3\nnginx: configuration file /etc/nginx/nginx.conf test failed',
  command: "nginx -t",
  diagnostics: [
    {
      level: "emerg",
      message: 'unknown directive "frobnicate"',
      file: "/etc/nginx/sites-available/app",
      line: 3,
    },
  ],
  warnings: 0,
}

/** A deprecation nginx places in one site ahead of the emergency in another. */
const twoFindings = {
  ...brokenTest,
  output:
    'nginx: [warn] the "listen ... http2" directive is deprecated, use the "http2" directive instead in /etc/nginx/sites-enabled/legacy:2\n' +
    brokenTest.output,
  diagnostics: [
    {
      level: "warn",
      message: 'the "listen ... http2" directive is deprecated, use the "http2" directive instead',
      file: "/etc/nginx/sites-available/legacy",
      line: 2,
    },
    ...brokenTest.diagnostics,
  ],
  warnings: 1,
}

/** A start or restart the config test turned down, as the engine route answers it. */
function refusedBy(action: "started" | "restarted", validation = brokenTest) {
  return (route: Route) =>
    route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "invalid_config",
          message: `nginx was not ${action}: its configuration test failed.\n${validation.output}`,
        },
        validation,
      }),
    })
}

/** nginx.service in the given state, answered in place of the running one. */
async function mockUnit(page: Page, overrides: Record<string, unknown>) {
  await page.route("**/api/v1/systemd/nginx.service", (route) =>
    json(route, { unit: { ...nginxUnit, activeSince: undefined, ...overrides }, properties: {} }),
  )
}

const stopped = { activeState: "inactive", subState: "dead" }
const failed = { activeState: "failed", subState: "failed", result: "exit-code", restarts: 3 }

/** Posts to the Services page's own routes, which the engine's controls must never use. */
async function watchSystemd(page: Page) {
  const posted: string[] = []
  await page.route("**/api/v1/systemd/nginx.service/*", (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    posted.push(route.request().url())
    return json(route, {})
  })
  return posted
}

test("restart is refused with nginx's own reason when its configuration fails", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const systemd = await watchSystemd(page)
  const engine: string[] = []
  await page.route("**/api/v1/proxy/engine/restart", (route) => {
    engine.push(route.request().method())
    return refusedBy("restarted")(route)
  })
  const reads: string[] = []
  await page.route("**/api/v1/proxy/config?**", (route) => {
    reads.push(new URL(route.request().url()).searchParams.get("path") ?? "")
    return json(route, configRead("server {\n    listen 80;\n    frobnicate on;\n}\n"))
  })
  await page.goto("/proxy")

  await page.getByRole("button", { name: "More nginx actions" }).click()
  await page.getByRole("menuitem", { name: "Restart nginx", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Restart nginx" })
  await expect(dialog.getByText(/configuration is tested first/)).toBeVisible()
  await dialog.getByRole("button", { name: "Restart", exact: true }).click()

  // The dialog stays, on nginx's own line placed at its file and line; the
  // toast of the whole output it used to be is gone in twelve seconds.
  await expect(
    dialog.getByText("nginx was not restarted: its configuration test failed."),
  ).toBeVisible()
  await expect(dialog.getByText(/Nothing nginx serves was interrupted/)).toBeVisible()
  const said = dialog.getByRole("list", { name: "What the test said" })
  await expect(said.getByText('unknown directive "frobnicate"')).toBeVisible()
  await expect(said.getByText("emerg", { exact: true })).toBeVisible()
  await expect(said.getByText("/etc/nginx/sites-available/app:3")).toBeVisible()
  // The whole output is there too, folded.
  await dialog.getByText("nginx -t output", { exact: true }).click()
  await expect(
    dialog.getByText(/configuration file \/etc\/nginx\/nginx.conf test failed/),
  ).toBeVisible()
  expect(engine).toEqual(["POST"])
  expect(systemd).toEqual([])

  // The file is one press away, at the line nginx named.
  await said.getByRole("button", { name: "Open at line 3" }).click()
  await expect(page.getByRole("dialog", { name: "Restart nginx" })).toHaveCount(0)
  const editor = page.getByRole("dialog", { name: /app/ })
  await expect(editor.locator(".monaco-editor .view-lines")).toContainText("frobnicate on;", {
    timeout: 20_000,
  })
  expect(reads).toEqual(["/etc/nginx/sites-available/app"])
  await expect(editor.getByRole("button", { name: "Save and reload" })).toBeVisible()
})

test("a stopped nginx leads with Start, and Reload waits in the menu", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockUnit(page, stopped)
  const systemd = await watchSystemd(page)
  const started: string[] = []
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/proxy/engine/start", async (route) => {
    started.push(route.request().method())
    await held
    // Once started, the unit reads as running.
    await mockUnit(page, { activeState: "active", subState: "running" })
    return json(route, { action: "start", unit: "nginx.service", output: "" })
  })
  await page.goto("/proxy")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("not running", { exact: true })).toBeVisible()
  await expect(identity.getByText("inactive (dead)")).toHaveCount(0)
  // Start has the line's one place; Reload waits in the menu and cannot be
  // pressed, the state beside the name saying why.
  await expect(identity.getByRole("button", { name: "Reload" })).toHaveCount(0)
  await expect(await inMenu(page, "Reload nginx")).toBeDisabled()
  // Stopped, it has nothing to restart or stop.
  await expect(page.getByRole("menuitem", { name: /Restart|Stop/ })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Service details" })).toBeVisible()
  await page.keyboard.press("Escape")

  const start = identity.getByRole("button", { name: "Start nginx" })
  // The one brand command on the line.
  await expect(start).toHaveAttribute("data-variant", "default")
  await start.click()
  await expect(identity.getByText("Starting…").first()).toBeVisible()
  release()
  await expect(page.getByText("nginx started")).toBeVisible()
  await expect(identity.getByText("running", { exact: true })).toBeVisible()
  // Running, Reload is the line's command again.
  const reload = identity.getByRole("button", { name: "Reload nginx" })
  await expect(reload).toBeEnabled()
  await expect(reload).toHaveAttribute("data-variant", "default")
  await expect(identity.getByRole("button", { name: "Start nginx" })).toHaveCount(0)
  expect(started).toEqual(["POST"])
  expect(systemd).toEqual([])
})

test("a start the config test refuses opens on what it said, and Start tries again", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockUnit(page, stopped)
  let broken = true
  const started: string[] = []
  await page.route("**/api/v1/proxy/engine/start", (route) => {
    started.push(route.request().method())
    return broken
      ? refusedBy("started")(route)
      : json(route, { action: "start", unit: "nginx.service", output: "" })
  })
  await page.goto("/proxy")

  await page.getByRole("button", { name: "Start nginx" }).click()
  const dialog = page.getByRole("dialog", { name: "Start nginx" })
  await expect(
    dialog.getByText("nginx was not started: its configuration test failed."),
  ).toBeVisible()
  await expect(dialog.getByText("Fix what the test found, then start nginx again.")).toBeVisible()
  await expect(dialog.locator(":focus")).toHaveCount(1)
  await expect(dialog.getByRole("button", { name: "Copy output" })).toBeVisible()
  await expect(dialog.getByText("/etc/nginx/sites-available/app:3")).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Open at line 3" })).toBeVisible()
  // No toast carries the refusal: the dialog does.
  await expect(page.getByText("nginx did not start")).toHaveCount(0)

  // Fixed in another window, the dialog's own Start tries again.
  broken = false
  const again = dialog.getByRole("button", { name: "Start", exact: true })
  await expect(again).toHaveAttribute("data-variant", "default")
  await again.click()
  await expect(page.getByText("nginx started")).toBeVisible()
  await expect(dialog).toHaveCount(0)
  expect(started).toEqual(["POST", "POST"])
})

test("a file opened from a refusal closes back into it, with the keyboard on its line", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockUnit(page, stopped)
  let broken = true
  const started: string[] = []
  await page.route("**/api/v1/proxy/engine/start", (route) => {
    started.push(route.request().method())
    return broken
      ? refusedBy("started", twoFindings)(route)
      : json(route, { action: "start", unit: "nginx.service", output: "" })
  })
  const reads: string[] = []
  await page.route("**/api/v1/proxy/config?**", (route) => {
    reads.push(new URL(route.request().url()).searchParams.get("path") ?? "")
    return json(route, configRead("server {\n    listen 80;\n    frobnicate on;\n}\n"))
  })
  await page.goto("/proxy")

  await page.getByRole("button", { name: "Start nginx" }).click()
  const dialog = page.getByRole("dialog", { name: "Start nginx" })
  await expect(dialog.getByRole("button", { name: "Open at line 2" })).toBeVisible()
  // The second line's file, by keyboard: the first is not the one to fix.
  await dialog.getByRole("button", { name: "Open at line 3" }).focus()
  await page.keyboard.press("Enter")
  await expect(dialog).toHaveCount(0)
  const editor = page.getByRole("dialog", { name: /app/ })
  await expect(editor.locator(".monaco-editor .view-lines")).toContainText("frobnicate on;", {
    timeout: 20_000,
  })
  await expect(editor.locator(":focus")).toHaveCount(1)
  await expect(editor.getByRole("button", { name: "Copy file path" })).not.toBeFocused()
  await expect(page.getByRole("tooltip")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(editor).toHaveCount(0)

  // Closing the file used to close the refusal for good and leave the
  // keyboard on the page's body; it comes back where the reader left it.
  await expect(
    dialog.getByText("nginx was not started: its configuration test failed."),
  ).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Open at line 3" })).toBeFocused()
  expect(reads).toEqual(["/etc/nginx/sites-available/app"])

  // Fixed there, the dialog's own Start tries again.
  broken = false
  await dialog.getByRole("button", { name: "Start", exact: true }).click()
  await expect(page.getByText("nginx started")).toBeVisible()
  await expect(dialog).toHaveCount(0)
  expect(started).toEqual(["POST", "POST"])
})

test("a fix saved while nginx is stopped is saved, and says it was not reloaded", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockUnit(page, stopped)
  await page.route("**/api/v1/proxy/engine/start", refusedBy("started"))
  await page.route("**/api/v1/proxy/config?**", (route) =>
    json(route, configRead("server {\n    listen 80;\n    frobnicate on;\n}\n")),
  )
  const saved: { reload: boolean; content: string }[] = []
  await page.route("**/api/v1/proxy/config", (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    saved.push(route.request().postDataJSON())
    // The file passed its test and was written; the reload had no nginx to signal.
    return route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "reload_failed",
          message:
            'reload failed: nginx: [error] open() "/run/nginx.pid" failed (2: No such file or directory)',
        },
        revision: configRevision(route.request().postDataJSON().content),
      }),
    })
  })
  await page.goto("/proxy")

  await page.getByRole("button", { name: "Start nginx" }).click()
  await page.getByRole("button", { name: "Open at line 3" }).click()
  const editor = page.getByRole("dialog", { name: /app/ })
  const lines = editor.locator(".monaco-editor .view-lines")
  await expect(lines).toContainText("frobnicate on;", { timeout: 20_000 })
  await lines.click()
  // Keys sent before Monaco has focus are lost on a busy machine.
  await expect(editor.locator(".monaco-editor.focused")).toBeVisible()
  await page.keyboard.press("End")
  // One input event: keys typed one by one are dropped by Monaco under load.
  await page.keyboard.insertText("fixed")
  await expect(lines).toContainText("fixed")
  await editor.getByRole("button", { name: "Save and reload" }).click()
  // The diff first, then the same command under it writes the file.
  await expect(editor.getByRole("button", { name: "Back to editing" })).toBeVisible()
  await editor.getByRole("button", { name: "Save and reload" }).click()

  // It was "Not applied" over a file that had been written, with the buffer
  // still marked unsaved.
  await expect(page.getByText("Saved, not reloaded")).toBeVisible()
  await expect(page.getByText(/\/run\/nginx\.pid" failed/)).toBeVisible()
  await expect(page.getByText("Not applied")).toHaveCount(0)
  await expect(editor.getByRole("button", { name: "Save and reload" })).toBeDisabled()
  expect(saved).toHaveLength(1)
  expect(saved[0].reload).toBe(true)
  expect(saved[0].content).toContain("fixed")
})

test("a start systemd itself fails is said in its words", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockUnit(page, stopped)
  await page.route(
    "**/api/v1/proxy/engine/start",
    failWith(502, {
      code: "command_failed",
      message:
        "systemctl exited 1: Job for nginx.service failed because the control process exited with error code.",
    }),
  )
  await page.goto("/proxy")
  await page.getByRole("button", { name: "Start nginx" }).click()
  await expect(page.getByText("nginx did not start")).toBeVisible()
  await expect(page.getByText(/Job for nginx.service failed/)).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("stop says what it takes offline and goes through the engine route", async ({ page }) => {
  await mockProxy(page, { included: true })
  const systemd = await watchSystemd(page)
  const stops: string[] = []
  await page.route("**/api/v1/proxy/engine/stop", (route) => {
    stops.push(route.request().method())
    return json(route, { action: "stop", unit: "nginx.service", output: "" })
  })
  await page.goto("/proxy")

  await page.getByRole("button", { name: "More nginx actions" }).click()
  await page.getByRole("menuitem", { name: "Stop nginx", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Stop nginx" })
  await expect(dialog.getByText(/goes offline until it is started again/)).toBeVisible()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog).toHaveCount(0)
  expect(stops).toEqual([])

  await page.getByRole("button", { name: "More nginx actions" }).click()
  await page.getByRole("menuitem", { name: "Stop nginx", exact: true }).click()
  await dialog.getByRole("button", { name: "Stop", exact: true }).click()
  await expect(page.getByText("nginx stopped")).toBeVisible()
  await expect(dialog).toHaveCount(0)
  expect(stops).toEqual(["POST"])
  expect(systemd).toEqual([])
})

test("an engine that won't start at boot says so, and Start at boot enables it", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockUnit(page, { unitFileState: "disabled", enabled: false })
  const enabled: string[] = []
  await page.route("**/api/v1/proxy/engine/enable", async (route) => {
    enabled.push(route.request().method())
    await mockUnit(page, { unitFileState: "enabled", enabled: true })
    return json(route, { action: "enable", unit: "nginx.service", output: "" })
  })
  await page.goto("/proxy")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("won't start at boot")).toBeVisible()
  await identity.getByRole("button", { name: "Start at boot" }).click()
  await expect(page.getByText("nginx starts at boot")).toBeVisible()
  // Starting at boot is the expected state, so the line no longer spends width on it.
  await expect(identity.getByText("starts at boot", { exact: true })).toHaveCount(0)
  await expect(identity.getByText("won't start at boot")).toHaveCount(0)
  await expect(identity.getByRole("button", { name: "Start at boot" })).toHaveCount(0)
  expect(enabled).toEqual(["POST"])
})

test("a masked engine is not offered a start or a boot setting that cannot work", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockUnit(page, { ...stopped, unitFileState: "masked", enabled: false })
  const posted: string[] = []
  await page.route("**/api/v1/proxy/engine/*", (route) => {
    posted.push(route.request().url())
    return route.fallback()
  })
  await page.goto("/proxy")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("masked, so it cannot start")).toBeVisible()
  await expect(identity.getByRole("button", { name: "Start at boot" })).toHaveCount(0)
  const start = identity.getByRole("button", { name: "Start nginx" })
  await expect(start).toBeDisabled()
  await start.hover({ force: true })
  await expect(page.getByRole("tooltip")).toHaveText("nginx.service is masked")
  expect(posted).toEqual([])
})

test("a failed engine says why, with its journal and a way to clear it", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockUnit(page, failed)
  const journals: string[] = []
  await page.route("**/api/v1/logs/search?**", (route) => {
    journals.push(new URL(route.request().url()).searchParams.get("limit") ?? "")
    return route.fallback()
  })
  const cleared: string[] = []
  await page.route("**/api/v1/proxy/engine/reset-failed", async (route) => {
    cleared.push(route.request().method())
    await mockUnit(page, { ...stopped, result: "success", restarts: 0 })
    return json(route, { action: "reset-failed", unit: "nginx.service", output: "" })
  })
  await page.goto("/proxy")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("failed", { exact: true })).toBeVisible()
  await expect(identity.getByRole("button", { name: "Start nginx" })).toBeVisible()
  // Start has the line's one place; Reload waits in the menu, greyed.
  await expect(identity.getByRole("button", { name: "Reload" })).toHaveCount(0)
  await expect(await inMenu(page, "Reload nginx")).toBeDisabled()
  await page.keyboard.press("Escape")

  await expect(page.getByText("nginx exited with an error")).toBeVisible()
  await expect(page.getByText("result exit-code · restarted 3 times by systemd")).toBeVisible()
  // The journal is read when the fold opens, not with the page.
  expect(journals).toEqual([])
  await page.getByRole("button", { name: "Last 30 journal lines" }).click()
  const journal = page.getByLabel("Journal")
  await expect(journal.getByText(/bind\(\) to 0\.0\.0\.0:80 failed/)).toBeVisible()
  await expect(journal.getByText(/Failed with result 'exit-code'/)).toBeVisible()
  expect(journals).toEqual(["30"])
  await page.getByRole("button", { name: "Read again" }).click()
  await expect.poll(() => journals.length).toBe(2)

  await expect(page.getByRole("link", { name: "Service details" })).toHaveAttribute(
    "href",
    "/processes/services/nginx.service",
  )
  await page.getByRole("button", { name: "Clear failed state" }).click()
  await expect(page.getByText("nginx's failed state cleared")).toBeVisible()
  await expect(page.getByText("nginx exited with an error")).toHaveCount(0)
  await expect(identity.getByText("not running", { exact: true })).toBeVisible()
  expect(cleared).toEqual(["POST"])
})

test("the journal opens on its newest lines, where the reason is", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockUnit(page, failed)
  await page.route("**/api/v1/logs/search?**", (route) => json(route, journalSearch(longJournal)))

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/proxy")
    await page.getByRole("button", { name: "Last 30 journal lines" }).click()
    const journal = page.getByLabel("Journal")
    const lines = journal.locator("p")
    await expect(lines).toHaveCount(30)
    // Thirty lines overflow the box at either width, so where it opens matters.
    expect(await journal.evaluate((well) => well.scrollHeight > well.clientHeight)).toBe(true)
    // toBeVisible ignores clipping inside a scroll box: compare the boxes.
    const inside = async (line: Locator) => {
      const [outer, inner] = await Promise.all([journal.boundingBox(), line.boundingBox()])
      return (
        outer !== null &&
        inner !== null &&
        inner.y >= outer.y - 1 &&
        inner.y + inner.height <= outer.y + outer.height + 1
      )
    }
    const failedWith = journal.getByText(/Failed with result 'exit-code'/)
    await expect.poll(() => inside(failedWith)).toBe(true)
    expect(await inside(journal.getByText(/bind\(\) to 0\.0\.0\.0:80 failed/))).toBe(true)
    expect(await inside(lines.first())).toBe(false)

    // Read again opens on the newest lines too.
    await journal.evaluate((well) => (well.scrollTop = 0))
    expect(await inside(failedWith)).toBe(false)
    await page.getByRole("button", { name: "Read again" }).click()
    await expect.poll(() => inside(failedWith)).toBe(true)
  }
})

test("a journal that cannot be read says so and can be read again", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockUnit(page, failed)
  let unreadable = true
  await page.route("**/api/v1/logs/search?**", (route) =>
    unreadable
      ? failWith(502, { code: "command_failed", message: "journalctl exited 1: access denied" })(
          route,
        )
      : route.fallback(),
  )
  await page.goto("/proxy")
  await page.getByRole("button", { name: "Last 30 journal lines" }).click()
  const failure = page.getByRole("alert").filter({ hasText: "journalctl exited 1: access denied" })
  await expect(failure).toBeVisible()
  unreadable = false
  await page.getByRole("button", { name: "Read again" }).click()
  await expect(
    page.getByLabel("Journal").getByText(/bind\(\) to 0\.0\.0\.0:80 failed/),
  ).toBeVisible()
  await expect(failure).toHaveCount(0)
})

test("a reader sees a failed engine's reason and journal, and none of its controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 })
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await mockUnit(page, { ...failed, unitFileState: "disabled", enabled: false })
  await page.goto("/proxy")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("won't start at boot")).toBeVisible()
  // The line holds the menu and no command; in it the page's own Refresh,
  // which a reader may press, and none of the engine's verbs.
  await expect(identity.getByRole("button")).toHaveCount(1)
  await expect(await inMenu(page, /^Refresh/)).toBeVisible()
  await expect(page.getByRole("menuitem")).toHaveCount(1)
  await page.keyboard.press("Escape")
  await expect(page.getByText("nginx exited with an error")).toBeVisible()
  await expect(page.getByRole("button", { name: "Clear failed state" })).toHaveCount(0)
  await page.getByRole("button", { name: "Last 30 journal lines" }).click()
  await expect(
    page.getByLabel("Journal").getByText(/bind\(\) to 0\.0\.0\.0:80 failed/),
  ).toBeVisible()
  await expect(page.getByRole("link", { name: "Service details" })).toBeVisible()
  const overflow = await page
    .locator("[data-slot='page']")
    .evaluate((element) => element.scrollWidth > element.clientWidth + 1)
  expect(overflow).toBe(false)
})

test("the stopped engine's controls and a refusal fit a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await mockUnit(page, { ...failed, unitFileState: "disabled", enabled: false })
  await page.route("**/api/v1/proxy/engine/start", refusedBy("started"))
  await page.goto("/proxy")

  const service = await inMenu(page, "Service details")
  const actions = page.getByRole("menu")
  await expectPhoneScreen(actions, "destinations", 390, 844)
  await expect(service).toHaveAttribute("href", /\/processes\/services\//)
  await actions.getByRole("menuitem", { name: "Back", exact: true }).click()
  await expect(actions).toHaveCount(0)

  await page.getByRole("button", { name: "Last 30 journal lines" }).click()
  await expect(page.getByLabel("Journal")).toBeVisible()
  const pageOverflow = await page
    .locator("[data-slot='page']")
    .evaluate((element) => element.scrollWidth > element.clientWidth + 1)
  expect(pageOverflow).toBe(false)

  await page.getByRole("button", { name: "Start nginx" }).click()
  const dialog = page.getByRole("dialog", { name: "Start nginx" })
  await expect(dialog.getByText("/etc/nginx/sites-available/app:3")).toBeVisible()
  await expect(dialog).toBeInViewport({ ratio: 1 })
  const dialogOverflow = await dialog.evaluate(
    (element) => element.scrollWidth > element.clientWidth + 1,
  )
  expect(dialogOverflow).toBe(false)
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
})

test("a running Docker Caddy ingress is tested and reloaded inside its container", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockStatus(page, {
    ...availability,
    nginx: false,
    nginxVersion: "",
    caddy: true,
    caddyVersion: "v2.8.4",
    certbot: false,
    ingressContainer: "edge",
    ingressId: "a11c4ddd",
    ingressState: "running",
  })
  const kinds: string[] = []
  await page.route("**/api/v1/proxy/test/last?**", (route) => {
    kinds.push(`test/last ${new URL(route.request().url()).searchParams.get("kind")}`)
    return route.fallback()
  })
  for (const path of ["test", "reload"]) {
    await page.route(`**/api/v1/proxy/${path}`, (route) => {
      kinds.push(`${path} ${route.request().postDataJSON().kind}`)
      if (path === "reload") return route.fallback()
      // The container's own `caddy validate`, which names the Caddyfile inside it.
      return json(route, {
        valid: true,
        output: "Valid configuration",
        command:
          "docker exec edge caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile",
        diagnostics: [
          {
            level: "warn",
            message:
              "Caddyfile input is not formatted; run 'caddy fmt --overwrite' to fix inconsistencies",
            file: "/etc/caddy/Caddyfile",
            line: 2,
          },
        ],
        warnings: 1,
      })
    })
  }
  await page.goto("/proxy")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("ingress")).toBeVisible()
  await expect(identity.getByText("edge", { exact: true })).toBeVisible()
  await expect(await inMenu(page, "Container logs")).toHaveAttribute(
    "href",
    "/docker/containers/a11c4ddd?tab=logs",
  )
  await page.keyboard.press("Escape")
  // The host's Caddyfile path is not the ingress's.
  await expect(identity.getByText("/etc/caddy/Caddyfile")).toHaveCount(0)

  await testConfig(page)
  const panel = page.getByRole("dialog", { name: "Caddy config test" })
  await expect(panel.getByText("Valid with 1 warning")).toBeVisible()
  // The file it names is the container's, which the editor would open on the host.
  await expect(panel.getByText("/etc/caddy/Caddyfile:2")).toBeVisible()
  await expect(panel.getByRole("button", { name: /^Open/ })).toHaveCount(0)
  await panel.getByRole("button", { name: "Close" }).click()
  await expect(panel).toHaveCount(0)
  await identity.getByRole("button", { name: "Reload" }).click()
  await expect(page.getByText("Caddy reloaded")).toBeVisible()
  expect(kinds.filter((kind) => !kind.startsWith("test/last"))).toEqual([
    "test caddy-ingress",
    "reload caddy-ingress",
  ])
  // Its last test is the ingress's, too.
  expect(kinds).toContain("test/last caddy-ingress")
  expect(
    kinds.filter((kind) => kind.startsWith("test/last") && kind !== "test/last caddy-ingress"),
  ).toEqual([])
})

test("an ingress the first deployment would start is not offered controls", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 })
  await mockProxy(page, { included: true })
  await mockStatus(page, {
    ...availability,
    nginx: false,
    nginxVersion: "",
    caddy: false,
    certbot: false,
    ingressState: "provisionable",
  })
  await page.goto("/proxy")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("No reverse proxy", { exact: true })).toBeVisible()
  await expect(identity.getByText("Caddy starts with the first deployment")).toBeInViewport({
    ratio: 1,
  })
  await expect(identity.getByText("ingress", { exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Reload" })).toHaveCount(0)
  await expect(await inMenu(page, "Test config")).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: /^Refresh/ })).toBeVisible()
  await page.keyboard.press("Escape")
  const overflow = await page
    .locator("[data-slot='page']")
    .evaluate((element) => element.scrollWidth > element.clientWidth + 1)
  expect(overflow).toBe(false)
})

/** A TLS nginx site, for lists long enough to be cut short. */
function site(name: string, overrides: Record<string, unknown> = {}) {
  return {
    ...vhosts[0],
    name,
    path: `/etc/nginx/sites-available/${name}`,
    enabledPath: `/etc/nginx/sites-enabled/${name}`,
    serverNames: [name],
    ...overrides,
  }
}

/**
 * Ten routes named so the alphabet puts the plain-HTTP site last, with a
 * Caddyfile site and a Docker ingress route among them.
 */
const tenRoutes = [
  site("alpha.example.com"),
  {
    ...vhosts[0],
    name: "blog.example.com",
    kind: "caddy",
    path: "/etc/caddy/Caddyfile",
    enabledPath: undefined,
    serverNames: ["blog.example.com"],
    certPath: undefined,
  },
  vhosts[2],
  ...["one", "two", "three", "four", "five", "six"].map((n) => site(`${n}.example.com`)),
  site("zz-plain.example.com", { tls: false, listen: ["80"], certPath: undefined }),
]

test("the routes lead with what needs attention and say how many there are", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/vhosts", (route) => json(route, tenRoutes))
  await page.goto("/proxy")

  const routes = page.getByRole("list", { name: "Sites" })
  const cards = routes.locator("[data-slot='choice-row']")
  await expect(cards).toHaveCount(8)
  // The list was the first eight by name and never said there were more.
  const sites = page.getByRole("region", { name: "Sites" })
  await expect(sites.getByText("8 of 10", { exact: true })).toBeVisible()
  await expect(sites.getByRole("link", { name: "All sites" })).toHaveAttribute(
    "href",
    "/proxy/sites",
  )
  await expect(cards.first()).toContainText("zz-plain.example.com")
  // A Caddyfile site and an ingress route are told apart, and neither names
  // the engine, which is the mark in the tile's corner.
  await expect(cards.filter({ hasText: "blog.example.com" })).toContainText("Caddyfile")
  await expect(cards.filter({ hasText: "shop.example.com" })).toContainText("Caddy route")
  await expect(routes.getByText("Docker Caddy ingress")).toHaveCount(0)

  // Each route leads to its own page, including a Docker ingress route.
  await expect(routes.getByRole("link", { name: "Open alpha.example.com" })).toHaveAttribute(
    "href",
    "/proxy/sites/alpha.example.com",
  )
  await expect(routes.getByRole("link", { name: "Open blog.example.com" })).toHaveAttribute(
    "href",
    "/proxy/sites/blog.example.com",
  )

  // The count and the freshness line fit a phone beside what they sit with.
  await page.setViewportSize({ width: 390, height: 900 })
  await expect(sites.getByText("8 of 10", { exact: true })).toBeVisible()
  await expect(page.getByText(/^Updated (just now|\d+s ago)$/)).toBeVisible()
  await expect(await inMenu(page, /^Refresh/)).toContainText(/updated (just now|\d+s ago)/)
  await page.keyboard.press("Escape")
  const overflow = await page
    .locator("[data-slot='page']")
    .evaluate((element) => element.scrollWidth > element.clientWidth + 1)
  expect(overflow).toBe(false)

  // The row is titled by its domain; its address keeps the file.
  await routes.getByRole("link", { name: "Open shop.example.com" }).click()
  await expect(page).toHaveURL(/\/proxy\/sites\/just-dashboard-shop$/)
})

test("a read-only account reads a route's file and is never sent to the site form", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  const reads: string[] = []
  await page.route("**/api/v1/proxy/config?**", (route) => {
    reads.push(new URL(route.request().url()).searchParams.get("path") ?? "")
    return json(route, { content: "server {\n    listen 443 ssl;\n    # served-from-disk\n}\n" })
  })
  await page.goto("/proxy")

  const routes = page.getByRole("list", { name: "Sites" })
  await expect(routes.locator("[data-slot='choice-row']")).toHaveCount(3)
  // Each route opens its own page, where a reader can view the configuration.
  await expect(routes.getByRole("link", { name: "Open app.example.com" })).toHaveAttribute(
    "href",
    "/proxy/sites/app.example.com",
  )
  // The ingress route has nothing a reader can open: its report needs an administrator.
  await expect(routes.getByRole("link", { name: /TLS report/ })).toHaveCount(0)
  await expect(routes.getByRole("button", { name: /just-dashboard-shop/ })).toHaveCount(0)

  await routes.getByRole("link", { name: "Open app.example.com" }).click()
  await page.getByRole("button", { name: "View config" }).first().click()
  const sheet = page.getByRole("dialog")
  // The editor loads on first use, which takes a while on a busy machine.
  await expect(sheet.locator(".monaco-editor .view-lines")).toContainText("served-from-disk", {
    timeout: 20_000,
  })
  expect(reads).toEqual(["/etc/nginx/sites-available/app.example.com"])
  await expect(sheet.getByRole("button", { name: /Save/ })).toHaveCount(0)
  await expect(sheet.getByRole("button", { name: "Test config" })).toHaveCount(0)
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com$/)
  await page.keyboard.press("Escape")
  await expect(sheet).toHaveCount(0)
})

test("a reader's file view shows its read in flight and why it failed, never an empty file", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  let hold = Promise.resolve()
  let release = () => {}
  let gone = true
  await page.route("**/api/v1/proxy/config?**", async (route) => {
    await hold
    return gone
      ? fileGone(route)
      : json(route, { content: "server {\n    # served-from-disk\n}\n" })
  })
  await page.goto("/proxy")

  hold = new Promise((resolve) => (release = resolve))
  const routes = page.getByRole("list", { name: "Sites" })
  await routes.getByRole("link", { name: "Open app.example.com" }).click()
  await page.getByRole("button", { name: "View config" }).first().click()
  const sheet = page.getByRole("dialog")
  // While the read is out there is no editor to take for an empty file.
  await expect(sheet.locator("[data-slot='pane'][aria-busy='true']")).toBeVisible()
  await expect(sheet.locator(".monaco-editor")).toHaveCount(0)

  // A file removed since the list was read says so, and nothing else is drawn.
  release()
  const failure = sheet.getByRole("status")
  await expect(failure).toHaveAttribute("data-kind", "missing")
  await expect(failure).toContainText("That file is not on disk.")
  await expect(failure).toContainText("removed or renamed since this page last loaded")
  await expect(
    failure.getByText("It may have been removed or renamed.", { exact: true }),
  ).toHaveCount(0)
  await failure.getByText("What the server said").click()
  await expect(failure.locator("pre")).toContainText("no such file or directory")
  await expect(sheet.locator(".monaco-editor")).toHaveCount(0)
  await expect(sheet.locator("[data-slot='pane']")).toHaveCount(0)
  const overflow = await sheet.evaluate((element) => element.scrollWidth > element.clientWidth + 1)
  expect(overflow).toBe(false)

  // Once it is back, Try again reads it.
  gone = false
  await failure.getByRole("button", { name: "Try again" }).click()
  await expect(sheet.locator(".monaco-editor .view-lines")).toContainText("served-from-disk", {
    timeout: 20_000,
  })
  await expect(failure).toHaveCount(0)
})

test("the config editor offers nothing to save over a file it could not read", async ({ page }) => {
  await mockProxy(page, { included: true })
  let gone = true
  await page.route("**/api/v1/proxy/config?**", (route) =>
    gone ? fileGone(route) : json(route, { content: "server {\n    # served-from-disk\n}\n" }),
  )
  await page.goto("/proxy/sites")
  // A site's file is a word in its row's menu.
  const card = page.locator("[data-slot='choice-row']").filter({ hasText: "app.example.com" })
  await card.getByRole("button", { name: "More actions for app.example.com" }).click()
  await page.getByRole("menuitem", { name: "Raw config" }).click()

  const sheet = page.getByRole("dialog")
  const missing = sheet.getByRole("status")
  await expect(missing).toHaveAttribute("data-kind", "missing")
  await expect(missing).toContainText("That file is not on disk.")
  // An empty buffer was one keystroke from Save and reload over the real file.
  for (const name of ["Test config", "Discard", "Save only", "Save and reload"]) {
    await expect(sheet.getByRole("button", { name, exact: true })).toHaveCount(0)
  }
  await expect(sheet.getByText("Validated before it takes effect")).toHaveCount(0)

  gone = false
  await sheet.getByRole("button", { name: "Try again" }).click()
  await expect(sheet.locator(".monaco-editor .view-lines")).toContainText("served-from-disk", {
    timeout: 20_000,
  })
  await expect(sheet.getByRole("button", { name: "Test config" })).toBeEnabled()
  await expect(sheet.getByRole("button", { name: "Save and reload" })).toBeDisabled()
})

test("the header says how old the page is, and Refresh reads every source again", async ({
  page,
}) => {
  await page.clock.install()
  await mockProxy(page, { included: true })
  const asked: string[] = []
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, "")
    if (request.method() === "GET") asked.push(path)
  })
  // The sites answer when told to, so the refresh can be seen in flight.
  let hold = Promise.resolve()
  let release = () => {}
  await page.route("**/api/v1/proxy/vhosts", async (route) => {
    await hold
    return json(route, vhosts)
  })
  await page.goto("/proxy")

  const header = page.locator("[data-slot='host-identity']")
  // Fresh reads carry a few seconds' age at most — the clock runs on while a
  // busy machine renders.
  const fresh = header.getByText(/^Updated (just now|[5-9]s ago)$/)
  await expect(fresh).toBeVisible()
  // The age is the oldest reading's, as the clock moves.
  await page.clock.fastForward(20_000)
  await expect(header.getByText(/^Updated [2-5]\ds ago$/)).toBeVisible()

  hold = new Promise((resolve) => (release = resolve))
  asked.length = 0
  // The menu says the age beside the verb, where the button's tooltip did.
  const refresh = await inMenu(page, /^Refresh/)
  await expect(refresh).toContainText(/updated [2-5]\ds ago/)
  await refresh.click()
  await expect(header.getByText("Refreshing…")).toBeVisible()
  // In flight, it cannot be pressed again.
  await expect(await inMenu(page, /^Refresh/)).toBeDisabled()
  await page.keyboard.press("Escape")
  // Every source the page shows is asked again, not only the fast ones.
  await expect
    .poll(() => asked, { timeout: 15_000 })
    .toEqual(
      expect.arrayContaining([
        "/certificates/",
        "/certificates/certbot",
        "/ports",
        "/proxy/status",
        "/proxy/streams/",
        "/proxy/vhosts",
        "/systemd/nginx.service",
      ]),
    )
  // The one still out keeps it refreshing.
  await expect(header.getByText("Refreshing…")).toBeVisible()
  release()
  await expect(fresh).toBeVisible()
  await expect(await inMenu(page, /^Refresh/)).toBeEnabled()
})

test("the age is the oldest reading's, which is the five-minute certificate list", async ({
  page,
}) => {
  await page.clock.install()
  await mockProxy(page, { included: true })
  // No certbot, so the certificate list is the only reading on a five-minute poll.
  await mockStatus(page, { ...availability, certbot: false })
  await page.goto("/proxy")
  const header = page.locator("[data-slot='host-identity']")
  await expect(header.getByText(/^Updated (just now|[5-9]s ago)$/)).toBeVisible()

  // Answered, not only asked: until the answers land every reading is as
  // old as the certificates, whatever the page counts.
  const answered: string[] = []
  page.on("requestfinished", (request) => {
    if (request.method() === "GET")
      answered.push(new URL(request.url()).pathname.replace(/^\/api\/v1/, ""))
  })
  // Past every thirty- and sixty-second poll, short of the certificates' five minutes.
  await page.clock.fastForward(75_000)
  await expect
    .poll(() => answered, { timeout: 15_000 })
    .toEqual(
      expect.arrayContaining([
        "/ports",
        "/proxy/status",
        "/proxy/streams/",
        "/proxy/vhosts",
        "/systemd/nginx.service",
      ]),
    )
  expect(answered).not.toContain("/certificates/")
  // A page that took its newest reading, or left the certificates out, read
  // "just now" here: everything else was read a moment ago. Asked twice, a
  // second apart, so the moment before the answers render cannot pass it.
  const age = header.getByText(/^Updated 1m [1-5]\ds ago$/)
  await expect(age).toBeVisible()
  // Fixed wait for a non-event: the age does not fall back to "just now" a second later.
  await page.waitForTimeout(1_000)
  await expect(age).toBeVisible()
})

test("a source that never answers a refresh is named, and Refresh asks it again", async ({
  page,
}) => {
  await page.clock.install()
  await mockProxy(page, { included: true })
  let hang = false
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let siteReads = 0
  await page.route("**/api/v1/proxy/vhosts", async (route) => {
    siteReads += 1
    if (hang) {
      await held
      // The page gave up on this read long ago; there is nobody to answer.
      return json(route, vhosts).catch(() => {})
    }
    return json(route, vhosts)
  })
  await page.goto("/proxy")
  const header = page.locator("[data-slot='host-identity']")
  await expect(header.getByText(/^Updated (just now|[5-9]s ago)$/)).toBeVisible()

  hang = true
  const before = siteReads
  await refreshAll(page)
  await expect(header.getByText("Refreshing…")).toBeVisible()
  await expect.poll(() => siteReads).toBe(before + 1)

  // Neither the client nor the server gives up on a read, so this one would
  // have kept the line on "Refreshing…" and Refresh disabled for good.
  await page.clock.fastForward(20_000)
  const late = header.getByText("No answer from sites", { exact: true })
  await expect(late).toBeVisible()
  await expect(header.getByText("Refreshing…")).toHaveCount(0)

  // Pressing it again abandons the read that never came back and asks afresh.
  hang = false
  const again = await inMenu(page, /^Refresh/)
  await expect(again).toBeEnabled()
  await expect(again).toContainText("No answer from sites")
  await again.click()
  await expect.poll(() => siteReads).toBe(before + 2)
  await expect(header.getByText(/^Updated (just now|[5-9]s ago)$/)).toBeVisible()
  await expect(late).toHaveCount(0)
  release()
})

test("a certificate's row leads to its certificate", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy")

  await page
    .getByRole("region", { name: "Certificates" })
    .locator("[data-slot='choice-row']")
    .filter({ hasText: "old.example.com" })
    .click()
  // The certificate's own page, not the list with the sheet's old `?cert=`.
  await expect(page).toHaveURL(/\/proxy\/certificates\/old\.example\.com(\?|$)/)
})

test("a status that fails after answering is reported rather than drawn as current", async ({
  page,
}) => {
  await page.clock.install()
  await mockProxy(page, { included: true })
  let statusFails = false
  await page.route("**/api/v1/proxy/status", (route) =>
    statusFails
      ? failWith(503, { code: "unavailable", message: "The proxy status could not be read" })(route)
      : json(route, availability),
  )
  await page.goto("/proxy")
  const identity = page.locator("[data-slot='host-identity']")
  const header = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("1.26.3", { exact: true })).toBeVisible()
  await expect(header.getByText(/^Updated (just now|[5-9]s ago)$/)).toBeVisible()
  await page.clock.fastForward(20_000)

  statusFails = true
  await refreshAll(page)
  // The engine line stays — it is the last answer — and the list says so.
  await expect(page.getByText("The proxy status could not be read")).toBeVisible()
  await expect(identity.getByText("1.26.3", { exact: true })).toBeVisible()
  await expect(page.getByText(/all within limits/)).toHaveCount(0)
  // Every other source answered just now, but the engine line is still the
  // status's last answer, and the page is as old as that. It read "Updated
  // just now" over it.
  await expect(header.getByText(/^Updated [2-5]\ds ago$/)).toBeVisible()
  await expect(header.getByText("Updated just now")).toHaveCount(0)

  statusFails = false
  await refreshAll(page)
  await expect(page.getByText("The proxy status could not be read")).toHaveCount(0)
})

test("a service state that cannot be read is not drawn from its last answer", async ({ page }) => {
  await mockProxy(page, { included: true })
  let unitFails = false
  await page.route("**/api/v1/systemd/nginx.service", (route) =>
    unitFails
      ? failWith(500, { code: "internal", message: "systemd did not answer" })(route)
      : route.fallback(),
  )
  await page.goto("/proxy")
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText(/^up \d/)).toBeVisible()

  unitFails = true
  await refreshAll(page)
  const unread = identity.getByText("couldn't read nginx.service")
  await expect(unread).toBeVisible()
  await expect(unread).toHaveAttribute("title", "systemd did not answer")
  await expect(identity.getByText(/^up \d/)).toHaveCount(0)
  await expect(identity.getByText("no service unit")).toHaveCount(0)
})

/**
 * nginx 1.26's commonest warning, which names no file, as the server places
 * it: at the two sites that claim the name, the second of which nginx ignores.
 */
const claimedTwice = {
  valid: true,
  output:
    'nginx: [warn] conflicting server name "app.example.com" on 0.0.0.0:80, ignored\n' +
    "nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\n" +
    "nginx: configuration file /etc/nginx/nginx.conf test is successful",
  command: "nginx -t",
  diagnostics: [
    {
      level: "warn",
      message: 'conflicting server name "app.example.com" on 0.0.0.0:80, ignored',
      claims: [
        { file: "/etc/nginx/sites-available/app.example.com", line: 3, ignored: false },
        { file: "/etc/nginx/sites-available/app-copy", line: 3, ignored: true },
      ],
    },
  ],
  warnings: 1,
}

const siteFile =
  "server {\n    listen 80;\n    server_name app.example.com;\n    frobnicate on;\n}\n"

/** The files the config editor reads, by path. */
async function watchConfigReads(page: Page) {
  const reads: string[] = []
  await page.route("**/api/v1/proxy/config?**", (route) => {
    reads.push(new URL(route.request().url()).searchParams.get("path") ?? "")
    return json(route, configRead(siteFile))
  })
  return reads
}

/** The config tests run, answered in turn by what `answers` holds, the last one again after it runs out. */
async function mockTests(page: Page, answers: unknown[]) {
  const runs: string[] = []
  await page.route("**/api/v1/proxy/test", (route) => {
    runs.push(route.request().postDataJSON().kind)
    return json(route, answers[Math.min(runs.length, answers.length) - 1])
  })
  return runs
}

test("Test config opens on its verdict, and a warning nginx places nowhere opens at the sites that claim the name", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await mockProxy(page, { included: true })
  const runs = await mockTests(page, [claimedTwice])
  const reads = await watchConfigReads(page)
  await page.goto("/proxy")

  await testConfig(page)
  const panel = page.getByRole("dialog", { name: "nginx config test" })
  // It was a toast that said "valid" and dropped the warning.
  await expect(panel.getByText("Valid with 1 warning")).toBeVisible()
  await expect(
    panel.getByText(
      "A reload would succeed. nginx accepts this configuration, but a warning can mean part of it is ignored.",
    ),
  ).toBeVisible()
  await expect(panel.getByText("tested just now")).toBeVisible()
  const said = panel.getByRole("list", { name: "What the test said" })
  await expect(said.getByText("warn", { exact: true })).toBeVisible()
  await expect(
    said.getByText('conflicting server name "app.example.com" on 0.0.0.0:80, ignored'),
  ).toBeVisible()
  const claims = said.getByRole("list", { name: "Sites that claim this name" })
  await expect(claims.getByRole("listitem")).toHaveCount(2)
  await expect(claims.getByRole("listitem").first()).toContainText(
    "served by /etc/nginx/sites-available/app.example.com:3",
  )
  await expect(claims.getByRole("listitem").last()).toContainText(
    "ignored in /etc/nginx/sites-available/app-copy:3",
  )
  expect(runs).toEqual(["nginx"])

  // The whole output, folded, and on the clipboard in one press.
  await panel.getByText("nginx -t output", { exact: true }).click()
  await expect(panel.getByText(/test is successful/)).toBeVisible()
  await panel.getByRole("button", { name: "Copy output" }).click()
  await expect(page.getByText("Output copied")).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(claimedTwice.output)

  // The site nginx ignored, at the line that claims the name.
  await claims.getByRole("button", { name: "Open at line 3 of app-copy" }).click()
  await expect(panel).toHaveCount(0)
  const editor = page.getByRole("dialog", { name: "app-copy" })
  await expect(editor.locator(".monaco-editor .view-lines")).toContainText(
    "server_name app.example.com;",
    { timeout: 20_000 },
  )
  expect(reads).toEqual(["/etc/nginx/sites-available/app-copy"])
  await editor.getByRole("button", { name: "Close" }).click()
  await expect(editor).toHaveCount(0)

  // Closing the file comes back to the test, on the line it left from, and
  // runs nothing again for a file that was not saved.
  await expect(panel.getByText("Valid with 1 warning")).toBeVisible()
  await expect(claims.getByRole("button", { name: "Open at line 3 of app-copy" })).toBeFocused()
  expect(runs).toEqual(["nginx"])
})

test("a test that fails offers the file at the line nginx names, and Test again runs it afresh", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let hold = false
  let answer: unknown = brokenTest
  const runs: string[] = []
  await page.route("**/api/v1/proxy/test", async (route) => {
    runs.push("POST")
    if (hold) await held
    return json(route, answer)
  })
  const reads = await watchConfigReads(page)
  await page.goto("/proxy")

  await testConfig(page)
  const panel = page.getByRole("dialog", { name: "nginx config test" })
  await expect(panel.getByText("Fails", { exact: true })).toBeVisible()
  await expect(
    panel.getByText(
      "nginx refuses this configuration, so a reload, start or restart is refused until it is fixed. A running nginx goes on serving what it loaded last.",
    ),
  ).toBeVisible()
  const said = panel.getByRole("list", { name: "What the test said" })
  await expect(said.getByText("emerg", { exact: true })).toBeVisible()
  await expect(said.getByText('unknown directive "frobnicate"')).toBeVisible()
  await expect(said.getByText("/etc/nginx/sites-available/app:3")).toBeVisible()

  await said.getByRole("button", { name: "Open at line 3" }).click()
  const editor = page.getByRole("dialog", { name: "app" })
  await expect(editor.locator(".monaco-editor .view-lines")).toContainText("frobnicate on;", {
    timeout: 20_000,
  })
  expect(reads).toEqual(["/etc/nginx/sites-available/app"])
  await editor.getByRole("button", { name: "Close" }).click()
  await expect(said.getByRole("button", { name: "Open at line 3" })).toBeFocused()

  // Fixed elsewhere: Test again says it is testing, and never shows the old
  // verdict under the new run.
  answer = passingTest
  hold = true
  await panel.getByRole("button", { name: "Test again" }).click()
  await expect(panel.getByText("Testing…").first()).toBeVisible()
  await expect(panel.getByText("Fails", { exact: true })).toHaveCount(0)
  release()
  await expect(panel.getByText("Valid", { exact: true })).toBeVisible()
  await expect(panel.getByText("A reload would succeed.", { exact: true })).toBeVisible()
  await expect(panel.getByRole("list", { name: "What the test said" })).toHaveCount(0)
  expect(runs).toEqual(["POST", "POST"])
})

/** What the server answers for a test that gave no verdict: an error, never "valid: false". */
const unfinished = (message: string) =>
  failWith(504, {
    code: "test_unfinished",
    message,
    reason:
      "A test that did not finish says nothing about the configuration either way, and nothing was changed.",
    retryable: true,
  })

test("a test that does not finish gives no verdict and keeps one Test again action", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  let fail = true
  const runs: string[] = []
  await page.route("**/api/v1/proxy/test", (route) => {
    runs.push("POST")
    return fail
      ? unfinished("nginx -t took longer than 30s and was stopped")(route)
      : json(route, passingTest)
  })
  await page.goto("/proxy")

  await testConfig(page)
  const panel = page.getByRole("dialog", { name: "nginx config test" })
  const alert = panel.getByRole("alert")
  await expect(alert.getByText("nginx -t took longer than 30s and was stopped")).toBeVisible()
  await expect(alert.getByText(/says nothing about the configuration either way/)).toBeVisible()
  // Not a verdict: nothing reads as nginx refusing its files.
  await expect(panel.getByText("Fails", { exact: true })).toHaveCount(0)
  await expect(panel.getByText(/refuses this configuration/)).toHaveCount(0)
  await expect(panel.getByRole("button", { name: "Copy output" })).toBeDisabled()
  await expect(page.getByText("nginx's configuration fails its test")).toHaveCount(0)
  fail = false
  await expect(alert.getByRole("button", { name: "Try again" })).toHaveCount(0)
  await panel.getByRole("button", { name: "Test again" }).click()
  await expect(panel.getByText("Valid", { exact: true })).toBeVisible()
  await expect(panel.getByRole("alert")).toHaveCount(0)
  expect(runs).toEqual(["POST", "POST"])
})

test("a reload whose test does not finish says nothing was reloaded, not that nginx refused", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route(
    "**/api/v1/proxy/reload",
    unfinished("nginx -t took longer than 30s and was stopped, so nothing was reloaded"),
  )
  await page.goto("/proxy")

  await page.locator("[data-slot='host-identity']").getByRole("button", { name: "Reload" }).click()
  await expect(page.getByText("Reload failed")).toBeVisible()
  await expect(
    page.getByText("nginx -t took longer than 30s and was stopped, so nothing was reloaded"),
  ).toBeVisible()
  await expect(page.getByRole("dialog", { name: "nginx config test" })).toHaveCount(0)
  await expect(page.getByText("nginx's configuration fails its test")).toHaveCount(0)
})

test("a reader is not asked about the config test and has no way to run one", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  const asked: string[] = []
  await page.route("**/api/v1/proxy/test/**", (route) => {
    asked.push(route.request().url())
    return route.fallback()
  })
  await page.goto("/proxy")

  await expect(
    page.getByRole("list", { name: "Sites" }).locator("[data-slot='choice-row']"),
  ).toHaveCount(3)
  await expect(await inMenu(page, "Test config")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(page.getByText(/config test/)).toHaveCount(0)
  expect(asked).toEqual([])
})

test("a reload the test refuses opens the test on what it said", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/reload", (route) =>
    route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "invalid_config", message: brokenTest.output },
        validation: brokenTest,
      }),
    }),
  )
  await page.goto("/proxy")

  await page.locator("[data-slot='host-identity']").getByRole("button", { name: "Reload" }).click()
  const panel = page.getByRole("dialog", { name: "nginx config test" })
  await expect(panel.getByText("Fails", { exact: true })).toBeVisible()
  await expect(
    panel.getByText(
      "The reload was refused, so nginx goes on serving what it loaded last. Fix what the test found, then reload again.",
    ),
  ).toBeVisible()
  await expect(panel.getByRole("button", { name: "Open at line 3" })).toBeVisible()
  // The panel says it; a toast of nginx's output cut short does not.
  await expect(page.getByText("Reload failed")).toHaveCount(0)
  await expect(page.getByText("nginx reloaded")).toHaveCount(0)
})

test("a reload that passes with a warning says so, and Show opens it", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/reload", (route) =>
    json(route, { validation: claimedTwice, reloaded: true, output: "" }),
  )
  await page.goto("/proxy")

  await page.locator("[data-slot='host-identity']").getByRole("button", { name: "Reload" }).click()
  await expect(page.getByText("nginx reloaded")).toBeVisible()
  await expect(page.getByText("Its config test has 1 warning.")).toBeVisible()
  await page.getByRole("button", { name: "Show", exact: true }).click()
  const panel = page.getByRole("dialog", { name: "nginx config test" })
  await expect(panel.getByText("Valid with 1 warning")).toBeVisible()
  await expect(
    panel.getByText(
      "nginx reloaded. nginx accepts this configuration, but a warning can mean part of it is ignored.",
    ),
  ).toBeVisible()
  // The reload's own test is placed as Test config's is: each site that
  // claims the name, a press away.
  const claims = panel.getByRole("list", { name: "Sites that claim this name" })
  await expect(claims.getByRole("listitem")).toHaveCount(2)
  await expect(
    claims.getByRole("button", { name: "Open at line 3 of app.example.com" }),
  ).toBeVisible()
  await expect(claims.getByRole("button", { name: "Open at line 3 of app-copy" })).toBeVisible()
})

/**
 * Two sites taking their server_name from one snippet, as the server places
 * them: at each site's server block, with the snippet's line under it.
 */
const sharedName = {
  valid: true,
  output:
    'nginx: [warn] conflicting server name "shared.example.com" on 0.0.0.0:80, ignored\n' +
    "nginx: configuration file /etc/nginx/nginx.conf test is successful",
  command: "nginx -t",
  diagnostics: [
    {
      level: "warn",
      message: 'conflicting server name "shared.example.com" on 0.0.0.0:80, ignored',
      claims: [
        {
          file: "/etc/nginx/sites-available/shop",
          line: 1,
          nameFile: "/etc/nginx/snippets/shared-name.conf",
          nameLine: 1,
          ignored: false,
        },
        {
          file: "/etc/nginx/sites-available/shop-staging",
          line: 2,
          nameFile: "/etc/nginx/snippets/shared-name.conf",
          nameLine: 1,
          ignored: true,
        },
      ],
    },
  ],
  warnings: 1,
}

test("sites sharing a server_name snippet are each placed at their own server block", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockTests(page, [sharedName])
  const reads = await watchConfigReads(page)
  await page.goto("/proxy")

  await testConfig(page)
  const panel = page.getByRole("dialog", { name: "nginx config test" })
  const claims = panel.getByRole("list", { name: "Sites that claim this name" })
  const [served, ignored] = [
    claims.getByRole("listitem").first(),
    claims.getByRole("listitem").last(),
  ]
  await expect(claims.getByRole("listitem")).toHaveCount(2)
  await expect(served).toContainText("served by /etc/nginx/sites-available/shop:1")
  await expect(served).toContainText("server_name in /etc/nginx/snippets/shared-name.conf:1")
  await expect(ignored).toContainText("ignored in /etc/nginx/sites-available/shop-staging:2")
  await expect(ignored).toContainText("server_name in /etc/nginx/snippets/shared-name.conf:1")

  await ignored.getByRole("button", { name: "Open at line 2 of shop-staging" }).click()
  const editor = page.getByRole("dialog", { name: "shop-staging" })
  await expect(editor).toBeVisible()
  expect(reads).toEqual(["/etc/nginx/sites-available/shop-staging"])
  await editor.getByRole("button", { name: "Close" }).click()
  await expect(
    ignored.getByRole("button", { name: "Open at line 2 of shop-staging" }),
  ).toBeFocused()
})

test("a file saved from the test's editor is tested again when it closes", async ({ page }) => {
  await mockProxy(page, { included: true })
  const runs = await mockTests(page, [brokenTest, passingTest])
  await watchConfigReads(page)
  const saved: { content: string; reload: boolean }[] = []
  await page.route("**/api/v1/proxy/config", (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    saved.push(route.request().postDataJSON())
    return json(route, {
      validation: passingTest,
      revision: configRevision(route.request().postDataJSON().content),
    })
  })
  await page.goto("/proxy")

  await testConfig(page)
  const panel = page.getByRole("dialog", { name: "nginx config test" })
  await panel.getByRole("button", { name: "Open at line 3" }).click()
  const editor = page.getByRole("dialog", { name: "app" })
  const lines = editor.locator(".monaco-editor .view-lines")
  await expect(lines).toContainText("frobnicate on;", { timeout: 20_000 })
  await lines.click()
  // Keys sent before Monaco has focus are lost on a busy machine.
  await expect(editor.locator(".monaco-editor.focused")).toBeVisible()
  await page.keyboard.press("End")
  // One input event: keys typed one by one are dropped by Monaco under load.
  await page.keyboard.insertText(" # fixed")
  await expect(lines).toContainText("# fixed")
  await editor.getByRole("button", { name: "Save only" }).click()
  await editor.getByRole("button", { name: "Save only" }).click()
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  await editor.getByRole("button", { name: "Close" }).click()

  // What the panel said was about the file before the save.
  await expect(panel.getByText("Valid", { exact: true })).toBeVisible()
  expect(runs).toEqual(["nginx", "nginx"])
  expect(saved).toHaveLength(1)
  expect(saved[0].reload).toBe(false)
})

test("the config test and the sites claiming a name fit a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await mockTests(page, [
    {
      ...claimedTwice,
      valid: false,
      output: `${claimedTwice.output}\n${brokenTest.output}`,
      diagnostics: [
        ...claimedTwice.diagnostics,
        ...sharedName.diagnostics,
        ...brokenTest.diagnostics,
      ],
    },
  ])
  await page.goto("/proxy")

  await testConfig(page)
  const panel = page.getByRole("dialog", { name: "nginx config test" })
  await expect(panel.getByText("/etc/nginx/sites-available/app-copy:3")).toBeVisible()
  await expect(panel.getByText("/etc/nginx/sites-available/app:3")).toBeVisible()
  await expect(
    panel.getByText("/etc/nginx/snippets/shared-name.conf:1", { exact: true }).last(),
  ).toBeVisible()
  await expect(panel).toBeInViewport({ ratio: 1 })
  // The sheet and the body that scrolls inside it.
  const wide = await panel.evaluate((element) =>
    [element, ...element.querySelectorAll(".overflow-y-auto")].some(
      (node) => node.scrollWidth > node.clientWidth + 1,
    ),
  )
  expect(wide).toBe(false)
  await expect(panel.getByRole("button", { name: "Test again" })).toBeInViewport()
})

/** The Configuration page's reads: the files the editor opens, by path, each answered with its own name in it. */
async function watchConfigFiles(page: Page) {
  const reads: string[] = []
  await page.route("**/api/v1/proxy/config?**", (route) => {
    const path = new URL(route.request().url()).searchParams.get("path") ?? ""
    reads.push(path)
    return json(route, configRead(configContents(path)))
  })
  return reads
}

/** Clicks into Monaco and waits until it has the keyboard, then types in one input event. */
async function typeInEditor(page: Page, editor: Locator, text: string) {
  const lines = editor.locator(".monaco-editor .view-lines")
  await expect(lines).toContainText("server_name", { timeout: 20_000 })
  await lines.click()
  await expect(editor.locator(".monaco-editor.focused")).toBeVisible()
  await page.keyboard.press("Control+End")
  await page.keyboard.insertText(text)
  await expect(lines).toContainText(text.trim())
}

test("the configuration page lists nginx's files by folder, each saying whether nginx reads it", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const reads = await watchConfigFiles(page)
  await page.goto("/proxy/config")

  // The page opens on nginx's directory with what it holds as facts, not tiles.
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("/etc/nginx")
  await expect(identity).toContainText("13 entries in 8 folders, including links")
  // A link and its file are one file read once; the module outside counts.
  await expect(identity).toContainText("7 unique files read, 3 unread")
  await expect(page.getByRole("button", { name: "Read by nginx 9" })).toBeVisible()
  // Who wrote them is the chips over the list, not counted on the line as well.
  await expect(identity).not.toContainText("by the dashboard")
  await expect(page.getByRole("button", { name: /^Managed 2$/ })).toBeVisible()
  await expect(page.getByRole("button", { name: /^By hand 7$/ })).toBeVisible()
  await expect(identity).toContainText("no test since the dashboard started")
  await expect(page.locator("[data-slot='stat-grid'], [data-slot='stat-tile']")).toHaveCount(0)

  const enabled = page.getByRole("list", { name: "Files in sites-enabled/" })
  const link = enabled.locator("[data-slot='choice-row']").filter({ hasText: "app.example.com" })
  await expect(link).toContainText("→ sites-available/app.example.com")
  await expect(link).toContainText("read")
  const available = page.getByRole("list", { name: "Files in sites-available/" })
  const old = available.locator("[data-slot='choice-row']").filter({ hasText: "old-site" })
  await expect(old).toContainText("not read")
  const site = available.locator("[data-slot='choice-row']").filter({ hasText: "app.example.com" })
  await expect(site).toContainText("via sites-enabled/app.example.com")
  await expect(site.getByText("managed", { exact: true })).toBeVisible()
  await expect(
    page
      .getByRole("list", { name: "Files in snippets/" })
      .locator("[data-slot='choice-row']")
      .filter({ hasText: "ssl-params.conf" }),
  ).toContainText("included by sites-available/app.example.com:12")

  // A password file is named and never opened; a module outside the
  // directory is named with where it is.
  const password = page.getByRole("list", { name: "Files in jd-auth/" })
  await expect(password).toContainText("the dashboard's password file, hidden")
  await expect(password.getByRole("button")).toHaveCount(0)
  const modules = page.getByRole("list", { name: "Files in modules-enabled/" })
  await expect(modules).toContainText(
    "→ /usr/share/nginx/modules-available/mod-http-geoip2.conf, outside /etc/nginx",
  )
  await expect(modules.getByRole("button")).toHaveCount(0)

  // Filters count what they leave, and a search narrows by path.
  await page.getByRole("button", { name: /^Not read/ }).click()
  await expect(page.locator("[data-slot='choice-row']")).toHaveCount(3)
  await page.getByRole("button", { name: /^All/ }).click()
  await page.getByLabel("Search files").fill("snip")
  await expect(page.locator("[data-slot='choice-row']")).toHaveCount(2)
  await page.getByLabel("Search files").fill("")

  // A link opens the file it points at, in the address bar so Back closes it.
  await enabled.getByRole("button", { name: "Edit sites-enabled/app.example.com" }).click()
  const editor = page.getByRole("dialog", { name: "app.example.com" })
  await expect(editor.locator(".monaco-editor .view-lines")).toContainText("server_name", {
    timeout: 20_000,
  })
  expect(reads).toEqual(["/etc/nginx/sites-available/app.example.com"])
  await expect(page).toHaveURL(/file=%2Fetc%2Fnginx%2Fsites-available%2Fapp\.example\.com/)
  await page.goBack()
  await expect(editor).toHaveCount(0)
})

test("a reader sees the files read-only, with no test and nothing of what nginx loads", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"] }),
  )
  let effectiveAsked = false
  await page.route("**/api/v1/proxy/effective", (route) => {
    effectiveAsked = true
    return route.fallback()
  })
  await watchConfigFiles(page)
  await page.goto("/proxy/config")

  // A reader is told nothing of the test they may not run, and gets no views but Files.
  await expect(page.locator("[data-slot='host-identity']")).toContainText("13 entries")
  await expect(page.locator("[data-slot='host-identity']")).not.toContainText("test")
  await expect(page.getByRole("button", { name: "Test config" })).toHaveCount(0)
  await expect(page.getByRole("tablist", { name: "Configuration views" })).toHaveCount(0)
  await expect(page.locator('[data-slot="page-view-controls"]')).toHaveCount(0)
  // A view named in the address is an administrator's; a reader stays on the files.
  await page.goto("/proxy/config?tab=settings")
  await expect(page.getByRole("combobox", { name: "Filter by folder" })).toBeVisible()
  await expect(page.getByRole("form", { name: "nginx settings" })).toHaveCount(0)
  await page.getByRole("button", { name: "View nginx.conf" }).click()
  const editor = page.getByRole("dialog", { name: "nginx.conf" })
  await expect(editor.locator(".monaco-editor .view-lines")).toContainText("server_name", {
    timeout: 20_000,
  })
  for (const name of ["Test config", "Save only", "Save and reload", "Discard"]) {
    await expect(editor.getByRole("button", { name, exact: true })).toHaveCount(0)
  }
  expect(effectiveAsked).toBe(false)
})

test("what nginx loads is listed in its order and searched by text, pattern and directive", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const reads = await watchConfigFiles(page)
  await page.goto("/proxy/config")
  await choosePageView(page, "What nginx loads")

  // The view is in the address, so a link and a reload open on it.
  await expect(page).toHaveURL(/[?&]tab=effective/)

  const order = page.getByRole("list", { name: "Files nginx loads" })
  await expect(order.locator("[data-slot='choice-row']")).toHaveCount(4)
  await expect(order.locator("[data-slot='choice-row']").nth(2)).toContainText(
    "sites-available/app.example.com",
  )
  await expect(order.locator("[data-slot='choice-row']").nth(2)).toContainText(
    "8 lines · via sites-enabled/app.example.com",
  )
  await expect(page.getByText(/^read (just now|\d+[smhd] ago)$/)).toBeVisible()

  const search = page.getByLabel("Search what nginx loads")
  await search.fill("proxy_pass")
  const matches = page.getByRole("list", { name: "Matches" })
  await expect(matches.locator("[data-slot='choice-row']")).toHaveCount(2)
  await expect(page.getByText("2 matches")).toBeVisible()
  await expect(matches.locator("[data-slot='choice-row']").first()).toContainText(
    "sites-available/app.example.com:6 · http › server app.example.com › location /",
  )
  await expect(matches.locator("mark").first()).toHaveText("proxy_pass")

  await page.getByRole("radio", { name: "Regex" }).click()
  await search.fill("listen\\s+4\\d\\d")
  await expect(matches.locator("[data-slot='choice-row']")).toHaveCount(1)
  await expect(matches.locator("mark")).toHaveText("listen 443")
  await search.fill("listen (")
  await expect(
    page.getByRole("alert").filter({ hasText: "Not a regular expression" }),
  ).toContainText("Not a regular expression")

  await page.getByRole("radio", { name: "Directive" }).click()
  await search.fill("listen 80")
  await expect(matches.locator("[data-slot='choice-row']")).toHaveCount(1)
  await expect(matches).toContainText("listen 80;")
  await expect(matches).toContainText("sites-available/legacy.example.com:2")

  // A match opens its file at its line, marked.
  await matches
    .getByRole("button", { name: "Open sites-available/legacy.example.com at line 2" })
    .click()
  const editor = page.getByRole("dialog", { name: "legacy.example.com" })
  await expect(editor.locator(".monaco-line-mark")).toHaveCount(1, { timeout: 20_000 })
  expect(reads).toEqual(["/etc/nginx/sites-available/legacy.example.com"])
})

test("a configuration nginx refuses shows its test in place of what it loads", async ({ page }) => {
  await mockProxy(page, { included: true })
  const reads = await watchConfigFiles(page)
  let refuse = true
  await page.route("**/api/v1/proxy/effective", (route) =>
    refuse
      ? route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "invalid_config",
              message: `nginx refuses its configuration, so it has nothing loaded to show.\n${brokenTest.output}`,
            },
            validation: { ...brokenTest, command: "nginx -T" },
          }),
        })
      : route.fallback(),
  )
  await page.goto("/proxy/config?tab=effective")

  await expect(page.getByText("nginx refuses its configuration", { exact: true })).toBeVisible()
  await expect(page.getByText('unknown directive "frobnicate"', { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Open at line 3" }).click()
  await expect(page.getByRole("dialog", { name: "app" })).toBeVisible()
  expect(reads).toEqual(["/etc/nginx/sites-available/app"])
  await page.getByRole("dialog", { name: "app" }).getByRole("button", { name: "Close" }).click()

  refuse = false
  await page.getByRole("button", { name: "Read again" }).click()
  await expect(page.getByRole("list", { name: "Files nginx loads" })).toBeVisible()
  await expect(page.getByText("nginx refuses its configuration", { exact: true })).toHaveCount(0)
})

test("the config editor shows the change before it saves, places a refusal in the file, and asks before it closes over changes", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await watchConfigFiles(page)
  const file = "/etc/nginx/snippets/ssl-params.conf"
  const saves: { content: string; reload: boolean }[] = []
  let refuse = true
  await page.route("**/api/v1/proxy/config", (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    saves.push(route.request().postDataJSON())
    if (!refuse)
      return json(route, {
        validation: passingTest,
        revision: configRevision(route.request().postDataJSON().content),
      })
    return route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "invalid_config", message: `nginx: [emerg] unknown directive "gzip_oops"` },
        validation: {
          valid: false,
          output: `nginx: [emerg] unknown directive "gzip_oops" in ${file}:9\nnginx: configuration file /etc/nginx/nginx.conf test failed`,
          command: "nginx -t",
          diagnostics: [
            { level: "emerg", message: 'unknown directive "gzip_oops"', file, line: 9 },
          ],
          warnings: 0,
        },
      }),
    })
  })
  await page.goto(`/proxy/config?file=${encodeURIComponent(file)}`)

  const editor = page.getByRole("dialog", { name: /ssl-params\.conf/ })
  await typeInEditor(page, editor, "gzip_oops on;")
  await expect(editor.getByText("unsaved", { exact: true })).toBeVisible()

  // Ctrl+S shows what changes; Back to editing keeps the buffer as it was.
  await page.keyboard.press("Control+s")
  await expect(editor.getByRole("button", { name: "Back to editing" })).toBeVisible()
  await expect(editor.getByText("gzip_oops on;").first()).toBeVisible()
  await expect(editor.getByText("+1", { exact: true })).toBeVisible()
  await expect(editor.getByText("Draft not yet tested")).toBeVisible()
  await expect(editor.getByText("nginx keeps running its current configuration.")).toBeVisible()
  expect(saves).toHaveLength(0)
  await editor.getByRole("button", { name: "Back to editing" }).click()
  await expect(editor.locator(".monaco-editor .view-lines")).toContainText("gzip_oops on;")

  await expect(editor.locator(".monaco-editor :focus")).toHaveCount(1)
  await page.keyboard.insertText(" # caret")
  await expect(editor.locator(".monaco-editor .view-lines")).toContainText("gzip_oops on; # caret")
  await page.keyboard.press("Control+z")

  // Search owns both save chords while the reload review is underneath it.
  await editor.getByRole("button", { name: "Save and reload" }).click()
  await expect(editor.getByText("Reloading nginx applies all pending changes.")).toBeVisible()
  const review = editor.getByRole("group", { name: "Review changes to ssl-params.conf" })
  await expect(review).toBeFocused()
  await review.dispatchEvent("keydown", { key: "s", ctrlKey: true, repeat: true })
  await page.keyboard.press("Control+k")
  const palette = page.getByRole("dialog", { name: "Command palette" })
  const search = palette.getByRole("combobox", { name: "Search dashboard" })
  await expect(search).toBeFocused()
  for (const chord of ["Control+s", "Meta+s"]) {
    await page.keyboard.press(chord)
    await expect(search).toBeFocused()
    expect(saves).toHaveLength(0)
  }
  await page.keyboard.press("Escape")
  await expect(palette).toHaveCount(0)
  await expect(review).toBeFocused()
  expect(saves).toHaveLength(0)
  await page.keyboard.press("Meta+s")
  await expect(editor.getByText("Not saved: the config test refuses it")).toBeVisible()
  await expect(
    editor.getByRole("group", { name: "Not saved: the config test refuses it" }),
  ).toBeFocused()
  await expect(editor.getByText('unknown directive "gzip_oops"', { exact: true })).toBeVisible()
  expect(saves).toHaveLength(1)
  expect(saves[0]).toMatchObject({ reload: true })
  await editor.getByRole("button", { name: "Go to line 9" }).click()
  await expect(editor.locator(".monaco-line-mark")).toHaveCount(1)
  await expect(editor.getByText("unsaved", { exact: true })).toBeVisible()

  // Closing over changes asks; keeping them keeps the editor.
  await editor.getByRole("button", { name: "Close", exact: true }).click()
  await page.getByRole("button", { name: "Keep editing" }).click()
  await expect(editor.locator(".monaco-editor .view-lines")).toContainText("gzip_oops on;")

  // A save that passes is said, and leaves nothing unsaved; Ctrl+S twice writes.
  refuse = false
  await editor.locator(".monaco-editor .view-lines").click()
  await expect(editor.locator(".monaco-editor.focused")).toBeVisible()
  await page.keyboard.press("Control+s")
  await expect(editor.getByRole("button", { name: "Back to editing" })).toBeVisible()
  await page.keyboard.press("Control+s")
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  expect(saves).toHaveLength(2)
  expect(saves[1]).toMatchObject({ reload: false })
  expect(saves[1].content).toContain("gzip_oops on;")
  await expect(editor.getByText("unsaved", { exact: true })).toHaveCount(0)
  await editor.getByRole("button", { name: "Close", exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(page).not.toHaveURL(/file=/)
})

test("a file the directory's includes cannot follow is said, and the files past it are not known", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const reads = await watchConfigFiles(page)
  await page.route("**/api/v1/proxy/files", (route) =>
    json(route, {
      ...configFiles,
      includesKnown: false,
      problem: {
        message: 'unexpected "}"',
        file: "/etc/nginx/sites-available/legacy.example.com",
        line: 5,
      },
    }),
  )
  await page.goto("/proxy/config")

  await expect(page.getByText("Not every include can be followed")).toBeVisible()
  await expect(page.locator("[data-slot='page']")).toContainText(
    'sites-available/legacy.example.com:5: unexpected "}".',
  )
  await expect(page.locator("[data-slot='host-identity']")).toContainText(
    "not every include followed",
  )
  await expect(
    page
      .getByRole("list", { name: "Files in snippets/" })
      .locator("[data-slot='choice-row']")
      .filter({ hasText: "unused.conf" }),
  ).toContainText("not known")
  await page.getByRole("button", { name: "Open at line 5" }).click()
  await expect(page.getByRole("dialog", { name: "legacy.example.com" })).toBeVisible()
  expect(reads).toEqual(["/etc/nginx/sites-available/legacy.example.com"])
})

test("Back to the configuration list after a fresh file link keeps the editor closed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await watchConfigFiles(page)
  const file = encodeURIComponent("/etc/nginx/sites-available/app.example.com")
  const list = page.getByRole("button", {
    name: "Edit sites-available/app.example.com",
  })
  const editor = page.getByRole("dialog", { name: /app\.example\.com/ })
  await page.goto("/proxy/config")
  await expect(list).toBeVisible()
  await page.goto("/proxy/config?file=" + file + "&view=file")
  await expect(editor).toBeVisible()
  await page.goBack()
  await expect(list).toBeVisible()
  await expect(page).toHaveURL(/\/proxy\/config$/)
  await expect(editor).toHaveCount(0)
  await page.goForward()
  await expect(editor).toBeVisible()
  await expect(page).toHaveURL("/proxy/config?file=" + file + "&view=file")

  // A new visit from another page should still resume the file.
  await page.goto("/proxy")
  await expect(page).toHaveURL(/\/proxy$/)
  await page.goto("/proxy/config")
  await expect(editor).toBeVisible()
  await expect(page).toHaveURL("/proxy/config?file=" + file)
})

test("the configuration page and its editor's diff fit a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await watchConfigFiles(page)
  const saves: string[] = []
  page.on("request", (request) => {
    if (request.method() === "PUT" && new URL(request.url()).pathname === "/api/v1/proxy/config")
      saves.push(request.url())
  })
  await page.goto("/proxy/config")
  await page.getByRole("button", { name: "Edit sites-available/app.example.com" }).click()
  const editor = page.getByRole("dialog", { name: /app\.example\.com/ })
  await typeInEditor(page, editor, "# phone")
  await expectPhoneBack(editor, "Close")
  await expect(page).toHaveURL(/[?&]file=/)
  const file = page.url()
  const review = editor.getByRole("button", { name: "Save only", exact: true })
  await review.click()
  const back = await expectPhoneBack(editor, "Back to editing")
  await expect(back).toBeInViewport()
  await expect(editor).toBeInViewport({ ratio: 1 })
  const wide = await editor.evaluate((element) =>
    [element, ...element.querySelectorAll(".overflow-y-auto")].some(
      (node) => node.scrollWidth > node.clientWidth + 1,
    ),
  )
  expect(wide).toBe(false)
  await back.click()
  const code = editor.locator(".monaco-editor.focused")
  await expect(code).toBeVisible()
  await expectPhoneBack(editor, "Close")
  await page.keyboard.insertText("-kept")
  await expect(code.locator(".view-lines")).toContainText("# phone-kept")

  if (await page.evaluate(() => "navigation" in window)) {
    await review.click()
    await expect(back).toBeVisible()
    await page.evaluate(() => history.back())
    await expect(code).toBeVisible()
    await expect(code.locator(".view-lines")).toContainText("# phone-kept")
  }
  await expect(page).toHaveURL(file)
  expect(saves).toEqual([])
})

test("raw config drafts survive Back and Forward with an unload guard while closed", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await watchConfigFiles(page)
  const file = "/etc/nginx/nginx.conf"
  const saves: { expectedRevision: string; content: string }[] = []
  await page.route("**/api/v1/proxy/config", (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    saves.push(route.request().postDataJSON())
    return route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "unavailable", message: "Save temporarily unavailable" },
      }),
    })
  })
  await page.goto("/proxy/config")
  await page.getByRole("button", { name: "Edit nginx.conf", exact: true }).click()
  const editor = page.getByRole("dialog", { name: /nginx\.conf/ })
  await typeInEditor(page, editor, "# retained through history")
  await page.goBack()
  await expect(editor).toHaveCount(0)
  expect(
    await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }),
  ).toBe(true)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`file=${encodeURIComponent(file)}`))
  await expect(editor.locator(".monaco-editor .view-lines")).toContainText(
    "# retained through history",
  )
  await editor.getByRole("button", { name: "Save only", exact: true }).click()
  await editor.getByRole("button", { name: "Save only", exact: true }).click()
  await expect.poll(() => saves.length).toBe(1)
  expect(saves[0].expectedRevision).toBe(configRevision(configContents(file)))
  expect(saves[0].content).toContain("# retained through history")
  await editor.getByRole("button", { name: "Back to editing", exact: true }).click()
  await editor.locator(".monaco-editor .view-lines").click()
  await expect(editor.locator(".monaco-editor.focused")).toBeVisible()
  await page.keyboard.press("Control+End")
  await expect(editor.locator(".monaco-editor .view-lines")).toContainText(
    "# retained through history",
  )
  await editor.getByRole("button", { name: "Discard", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Discard changes?" })
    .getByRole("button", { name: "Discard", exact: true })
    .click()
  await expect(editor.locator(".monaco-editor .view-lines")).not.toContainText(
    "# retained through history",
  )
  expect(
    await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }),
  ).toBe(false)
})

test("raw config stale saves retain drafts and require review against the newer revision", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const file = "/etc/nginx/nginx.conf"
  let content = "server { server_name original.example.com; }\n"
  const originalRevision = configRevision(content)
  let revision = originalRevision
  const saves: { content: string; expectedRevision: string }[] = []
  await page.route("**/api/v1/proxy/config?**", (route) => json(route, { content, revision }))
  await page.route("**/api/v1/proxy/config", (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    const body = route.request().postDataJSON()
    saves.push(body)
    if (body.expectedRevision !== revision)
      return route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "config_conflict", message: "File changed" } }),
      })
    content = body.content
    revision = configRevision(content)
    return json(route, { revision, validation: passingTest })
  })
  await page.goto(`/proxy/config?file=${encodeURIComponent(file)}`)
  const editor = page.getByRole("dialog", { name: /nginx\.conf/ })
  await typeInEditor(page, editor, "# my retained draft")
  content = "server { server_name newer.example.com; }\n"
  const newerRevision = configRevision(content)
  revision = newerRevision
  await editor.getByRole("button", { name: "Save only", exact: true }).click()
  await editor.getByRole("button", { name: "Save only", exact: true }).click()
  await expect(editor.getByText("File changed — draft retained", { exact: true })).toBeVisible()
  await expect(editor.locator(".monaco-editor .view-lines")).toContainText("# my retained draft")
  expect(content).toContain("newer.example.com")
  expect(saves[0].expectedRevision).toBe(originalRevision)
  await expect(editor.getByRole("button", { name: "Save and reload", exact: true })).toBeDisabled()
  await editor.getByText("Compare current file with your draft", { exact: true }).click()
  await editor.getByText("Current file on disk", { exact: true }).click()
  await expect(
    editor.getByText("server { server_name newer.example.com; }", { exact: true }).first(),
  ).toBeVisible()
  await editor.getByRole("button", { name: "Review draft against current file" }).click()
  await expect(editor.getByRole("button", { name: "Back to editing" })).toBeVisible()
  await editor.getByRole("button", { name: "Save only", exact: true }).click()
  await expect(editor.getByText("unsaved", { exact: true })).toHaveCount(0)
  expect(saves[1].expectedRevision).toBe(newerRevision)
  expect(content).toContain("# my retained draft")
})

test("raw config test conflicts retain the draft and expose the native newer file", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const file = "/etc/nginx/nginx.conf"
  let content = "server { server_name original.example.com; }\n"
  await page.route("**/api/v1/proxy/config?**", (route) => json(route, configRead(content)))
  await page.route("**/api/v1/proxy/validate", (route) => {
    content = "server { server_name native.example.com; }\n"
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "config_conflict", message: "Native file changed during test" },
      }),
    })
  })
  await page.goto(`/proxy/config?file=${encodeURIComponent(file)}`)
  const editor = page.getByRole("dialog", { name: /nginx\.conf/ })
  await typeInEditor(page, editor, "# retain my test draft")
  await editor.getByRole("button", { name: "Test config", exact: true }).click()
  await expect(editor.getByText("File changed — draft retained", { exact: true })).toBeVisible()
  await expect(editor.locator(".monaco-editor .view-lines")).toContainText("# retain my test draft")
  await expect(editor.getByRole("button", { name: "Save only", exact: true })).toBeDisabled()
  await editor.getByText("Compare current file with your draft", { exact: true }).click()
  await editor.getByText("Current file on disk", { exact: true }).click()
  await expect(
    editor.getByText("server { server_name native.example.com; }", { exact: true }).last(),
  ).toBeVisible()
})

test("a raw editor cannot test or publish its buffer after working-state cleanup", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await watchConfigFiles(page)
  let tests = 0
  let writes = 0
  await page.route("**/api/v1/proxy/validate", (route) => {
    tests += 1
    return json(route, passingTest)
  })
  await page.route("**/api/v1/proxy/config", (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    writes += 1
    return json(route, { revision: "b".repeat(64), validation: passingTest })
  })
  await page.goto(`/proxy/config?file=${encodeURIComponent("/etc/nginx/nginx.conf")}`)
  const editor = page.getByRole("dialog", { name: /nginx\.conf/ })
  await typeInEditor(page, editor, "# prior account buffer")
  // Keep the old mount to exercise the interval before an account-keyed
  // workspace remount. Its controls must refuse the cleared owner's buffer.
  await page.evaluate(() => window.dispatchEvent(new Event("jd-working-state-cleared")))
  await editor.getByRole("button", { name: "Test config", exact: true }).click()
  await editor.getByRole("button", { name: "Save only", exact: true }).click()
  await editor.getByRole("button", { name: "Save only", exact: true }).click()
  await page.keyboard.press("Control+s")
  expect(tests).toBe(0)
  expect(writes).toBe(0)
})

test("a host with no reverse proxy is asked to install nginx, certbot riding along", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockStatus(page, {
    ...availability,
    nginx: false,
    nginxVersion: "",
    caddy: false,
    certbot: false,
  })
  await page.route("**/api/v1/packages/updates", (route) =>
    json(route, {
      available: true,
      manager: "apt",
      packages: [],
      securityCount: 0,
      securityFiltering: true,
      rebootRequired: false,
      lastChecked: new Date().toISOString(),
    }),
  )
  const installs: string[][] = []
  await page.route("**/api/v1/packages/install", (route) => {
    installs.push(route.request().postDataJSON().packages)
    return route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "internal", message: "stopped by the test" } }),
    })
  })
  await page.goto("/proxy")

  const setup = page.locator("[data-slot='engine-setup']")
  await expect(
    setup.getByRole("heading", { name: "Put nginx in front of this server" }),
  ).toBeVisible()
  await expect(setup.getByText("apt install nginx certbot python3-certbot-nginx")).toBeVisible()
  // Nothing the host does not have yet is drawn empty beside the question.
  await expect(page.getByRole("region", { name: "Certificates" })).toHaveCount(0)
  await expect(page.getByText("Nothing configured yet")).toHaveCount(0)
  // The identity line keeps what is true without an engine and drops its zeros.
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText(/internet-facing/)).toBeVisible()
  await expect(identity.getByText(/^0 sites/)).toHaveCount(0)

  await setup.getByRole("button", { name: "Install nginx and certbot" }).click()
  await expect.poll(() => installs).toEqual([["nginx", "certbot", "python3-certbot-nginx"]])

  await setup.getByRole("switch", { name: "Also install certbot" }).click()
  await expect(setup.getByText("apt install nginx", { exact: true })).toBeVisible()
  await setup.getByRole("button", { name: "Install nginx", exact: true }).click()
  await expect.poll(() => installs.at(-1)).toEqual(["nginx"])

  await page.setViewportSize({ width: 390, height: 900 })
  const overflow = await page
    .locator("[data-slot='page']")
    .evaluate((element) => element.scrollWidth > element.clientWidth + 1)
  expect(overflow).toBe(false)
})

test("a host whose sites keep no access log claims no zero on any card", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/traffic", (route) =>
    json(route, {
      observedAt: new Date().toISOString(),
      sites: vhosts
        .filter((v) => v.kind === "nginx")
        .map((v) => ({
          site: v.name,
          file: v.path,
          engine: "nginx",
          status: "unavailable",
          reason: "access_log off",
          requests: 0,
          errorRate: 0,
          bytes: 0,
          complete: true,
          points: [],
        })),
    }),
  )
  await page.goto("/proxy")

  // A site whose record cannot be read has no hour, which is not a quiet one:
  // its column holds a dash, never "0 req/h".
  const cards = page.getByRole("list", { name: "Sites" }).locator("[data-slot='choice-row']")
  await expect(cards).toHaveCount(3)
  const hours = page.locator("[data-site-reading='hour']")
  await expect(hours).toHaveCount(3)
  for (const hour of await hours.all()) await expect(hour).toHaveText("—")
  await expect(page.getByText("0 req/h")).toHaveCount(0)
  // And no band is drawn to say so a second time.
  await expect(page.getByRole("region", { name: "Live traffic" })).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Recent errors" })).toHaveCount(0)
})

test("a quiet host's header drops its zeros, and the certificates say there are none", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const site = vhosts.find((v) => v.name === "legacy.example.com")!
  await page.route("**/api/v1/proxy/vhosts", (route) => json(route, [site]))
  await page.route("**/api/v1/certificates/", (route) => json(route, []))
  await page.goto("/proxy")

  // Zero certificates and zero streams are the sections' to say, not the line's.
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByRole("link", { name: /^1 site, 0 on TLS$/ })).toBeVisible()
  await expect(identity.getByText(/^0 certificates/)).toHaveCount(0)
  await expect(identity.getByText(/^0 streams/)).toHaveCount(0)
  // The section says it once, in one line with the way to a certificate.
  const certificates = page.getByRole("region", { name: "Certificates" })
  await expect(certificates.locator("[data-slot='choice-row']")).toHaveCount(0)
  await expect(certificates.getByRole("link", { name: "All certificates" })).toHaveCount(0)
  await expect(certificates.getByRole("link")).toHaveCount(1)
  // The one site is on plain HTTP in front of an application, which its card says.
  const card = page.getByRole("list", { name: "Sites" }).locator("[data-slot='choice-row']")
  await expect(card).toHaveCount(1)
  await expect(card.locator("[data-site-reading='tls']")).toContainText("Plain HTTP")
})

test("a clean config test is a toast, and Show output opens the panel on it", async ({ page }) => {
  await mockProxy(page, { included: true })
  const runs = await mockTests(page, [passingTest])
  await page.goto("/proxy")

  await testConfig(page)
  // A window-high panel holding one green line was all ground and no answer.
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "nginx config is valid" })
  await expect(toast).toContainText("A reload would succeed.")
  const panel = page.getByRole("dialog", { name: "nginx config test" })
  await expect(panel).toHaveCount(0)
  expect(runs).toEqual(["nginx"])

  // The output is the one thing left to read, so it opens unfolded.
  await toast.getByRole("button", { name: "Show output" }).press("Enter")
  await expect(toast).toHaveCount(0)
  await expect(panel.locator(":focus")).toHaveCount(1)
  for (const key of ["Tab", "Shift+Tab"]) {
    await page.keyboard.press(key)
    await expect(panel.locator(":focus")).toHaveCount(1)
  }
  await expect(panel.getByText("Valid", { exact: true })).toBeVisible()
  await expect(panel.getByText(/test is successful/)).toBeVisible()
  // Run from the open panel, it answers there.
  await panel.getByRole("button", { name: "Test again" }).click()
  await expect(panel.getByText("Valid", { exact: true })).toBeVisible()
  expect(runs).toEqual(["nginx", "nginx"])
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: "More nginx actions" })).toBeFocused()
})

test("the modules sit beside the version, and one a package provides installs from the list", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/modules/**", (route) => json(route, streamModules))
  const installs: unknown[] = []
  await page.route("**/api/v1/packages/install", (route) => {
    installs.push(route.request().postDataJSON())
    return route.fulfill({ status: 500, contentType: "application/json", body: "{}" })
  })
  await page.goto("/proxy")

  const identity = page.locator("[data-slot='host-identity']")
  // In the line of facts it was the one item that wrapped, onto a row of its own.
  const trigger = identity.getByRole("button", { name: /^1 module missing/ })
  const title = identity.locator("p").filter({ hasText: "nginx" }).first()
  await expect(title.getByRole("button", { name: /module missing/ })).toBeVisible()
  await trigger.click()
  const list = page.getByRole("list", { name: "nginx modules" })
  await list.getByRole("button", { name: "Install stream (libnginx-mod-stream)" }).click()
  await expect.poll(() => installs).toEqual([{ packages: ["libnginx-mod-stream"] }])
  await expect(list).toHaveCount(0)
})

/** What GET /proxy/upstreams answers for the two nginx sites: one up, one refusing. */
const upstreamCheck = {
  checkedAt: new Date().toISOString(),
  targets: [
    {
      site: "app.example.com",
      kind: "http",
      directive: "proxy_pass",
      address: "127.0.0.1:3000",
      file: "/etc/nginx/sites-available/app.example.com",
      line: 12,
      state: "up",
      ms: 2,
      owner: "node",
    },
    {
      site: "legacy.example.com",
      kind: "http",
      directive: "proxy_pass",
      address: "127.0.0.1:8080",
      file: "/etc/nginx/sites-available/legacy.example.com",
      line: 12,
      state: "refused",
    },
  ],
}

/** The list and the health check can finish independently. */
async function holdOverviewRead(page: Page, path: string, answer: unknown) {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(`**/api/v1/proxy/${path}`, async (route) => {
    await held
    return json(route, answer)
  })
  return release
}

for (const width of [1280, 390]) {
  test(`the overview opens as a project's header, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockProxy(page, { included: true })
    await page.goto("/proxy")

    const identity = page.locator("[data-slot='host-identity']")
    await expect(identity.getByText(/^up \d/)).toBeVisible()
    // On the page's own ground with a rule under it, not a framed bar.
    await expect(identity).toHaveAttribute("data-layout", "project")
    await expect(identity).not.toHaveAttribute("data-bar")
    expect(await identity.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("0px")
    // One command, the brand's, and the menu after it: it held five controls.
    const reload = identity.getByRole("button", { name: "Reload nginx" })
    await expect(reload).toHaveAttribute("data-variant", "default")
    await expect(identity.getByRole("button")).toHaveCount(2)
    await expect(identity.getByRole("link", { name: "Alerts" })).toHaveCount(0)
    // The command stands on the name's row, at a phone's width too, where it
    // is drawn as its icon after the name.
    await risen(page)
    const name = await identity.getByText("nginx", { exact: true }).boundingBox()
    const command = await reload.boundingBox()
    expect(Math.abs(command!.y + command!.height / 2 - (name!.y + name!.height / 2))).toBeLessThan(
      12,
    )
    expect(name!.x + name!.width).toBeLessThanOrEqual(command!.x)
    // The sites are the first block under it: what the engine serves, before
    // anything about how it has been doing.
    const sites = await page.getByRole("region", { name: "Sites" }).boundingBox()
    const line = await identity.boundingBox()
    expect(sites!.y).toBeGreaterThan(command!.y)
    expect(sites!.y - (line!.y + line!.height)).toBeLessThan(64)
    await expect(page.locator("[data-slot='route-picture']")).toHaveCount(0)
    const overflow = await page
      .locator("[data-slot='page']")
      .evaluate((element) => element.scrollWidth > element.clientWidth + 1)
    expect(overflow).toBe(false)
  })

  test(`a route is one height whatever is known of its upstream, and the list holds still, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockProxy(page, { included: true })
    const releaseSites = await holdOverviewRead(page, "vhosts", vhosts)
    const releaseCheck = await holdOverviewRead(page, "upstreams", upstreamCheck)
    await page.goto("/proxy")

    const boxes = (items: Locator) =>
      items.evaluateAll((all) =>
        all.map((item) => {
          const { y, height } = item.getBoundingClientRect()
          return { y, height }
        }),
      )
    const ghosts = page
      .getByRole("region", { name: "Sites" })
      .locator("[data-slot=choice-list-skeleton] > li")
    await expect(ghosts).toHaveCount(3)
    await risen(page)
    const before = await boxes(ghosts)

    // The site names replace the placeholders while the check is still pending.
    releaseSites()
    const rows = page.getByRole("list", { name: "Sites" }).locator("[data-slot=choice-row]")
    await expect(rows).toHaveCount(3)
    const legacy = rows.filter({ hasText: "legacy.example.com" })
    const status = (word: string) =>
      legacy.getByText(word, { exact: true }).filter({ visible: true })
    await expect(status("Checking")).toBeVisible()
    await risen(page)
    const pending = await boxes(rows)
    expect(pending).toEqual(before)
    expect(new Set(pending.map((box) => box.height)).size).toBe(1)
    const links = rows.locator("a[href]")
    await expect(links).toHaveCount(3)
    const destinations = () =>
      links.evaluateAll((items) => items.map((link) => link.getAttribute("href")))
    const order = await destinations()

    releaseCheck()
    await expect(status("Not answering")).toBeVisible()
    await expect(page.getByRole("list", { name: "Upstreams" })).toHaveCount(0)
    await risen(page)
    // Compare destinations too. Two equally tall cards could have traded places.
    expect(await destinations()).toEqual(order)
    expect(await boxes(rows)).toEqual(pending)
    if (width >= 640) {
      await expect(legacy.getByText("upstream refused", { exact: true })).toBeVisible()
      await expect(
        rows.filter({ hasText: "app.example.com" }).getByText("answers in 2 ms"),
      ).toBeVisible()
    }
  })
}

test("the engine's line keeps its place while the sites are read", async ({ page }) => {
  await mockProxy(page, { included: true })
  const release = await holdOverviewRead(page, "vhosts", vhosts)
  await page.goto("/proxy")
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText(/^up \d/)).toBeVisible()
  await risen(page)
  const loading = await identity.boundingBox()

  release()
  await expect(
    page.getByRole("list", { name: "Sites" }).locator("[data-slot='choice-row']"),
  ).toHaveCount(3)
  await expect(identity.getByRole("link", { name: "3 sites, 2 on TLS" })).toBeVisible()
  await risen(page)
  const loaded = await identity.boundingBox()
  expect(loaded?.y).toBe(loading?.y)
  expect(loaded?.height).toBe(loading?.height)
})
