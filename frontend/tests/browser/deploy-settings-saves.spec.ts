import { expect, test, type Page, type Route } from "@playwright/test"
import {
  expectSaved,
  json,
  mockProject,
  saveBar,
  saveSettings,
  vulnerableScanReading,
} from "./deploy-fixture"
import { changeRead, leave, nextRound, open, slowly } from "./instant-fixture"

/**
 * What a settings form stands on while it is saved and right after. The answer to a save stands
 * until a read that was asked for after it is there, whatever that one says; what was read before it
 * is from before the save, however late it comes (`useSettingDraft`, `useConfiguration`).
 */

const configuration = "**/api/v1/deploy/7/environments/12/configuration"

/** A project's settings, its source among them, kept by a server that takes one save per revision. */
async function mockSource(page: Page, stored: { ref: string; subdirectory: string }) {
  await mockProject(page)
  await page.route("**/api/v1/deploy/credentials", (route) => json(route, []))
  const server = {
    source: { kind: "git", mode: "git_url", url: "https://github.com/acme/api.git", ...stored },
    runtime: {
      image: "",
      command: ["bun", "start"],
      internalPort: 3000,
      strategy: "blue_green",
      memoryMb: 256,
    },
    checks: [] as { name: string }[],
    domains: [] as { hostname: string; https: boolean; ownership: string }[],
    revision: 3,
    refused: 0,
    reads: 0,
    /** Whether the line drops before a save is answered, be it stored or refused. */
    dropped: false,
    /** Waited for before a read, or the answer to a save, leaves the server. */
    read: Promise.resolve(),
    answer: Promise.resolve(),
  }
  const body = () => ({
    revision: server.revision,
    source: { ...server.source },
    build: { method: "recipe", recipe: "node" },
    runtime: { ...server.runtime },
    dependencies: [],
    checks: server.checks,
    domains: server.domains,
    variables: [],
    pending: { pending: false, desiredRevision: server.revision, changes: [] },
  })
  /** Whether a save is for the revision that is stored. It is answered here if it is not. */
  const stale = async (route: Route, revision: number) => {
    if (revision === server.revision) return false
    server.refused++
    if (server.dropped) await route.abort("connectionreset")
    else
      await route.fulfill({
        status: 409,
        json: { error: { code: "revision_conflict", message: "The settings changed." } },
      })
    return true
  }
  await page.route(configuration, async (route) => {
    if (route.request().method() === "PUT") {
      const { revision, runtime, checks } = route.request().postDataJSON() as typeof server
      if (await stale(route, revision)) return
      // The table of checks takes one of a name, and says no more than that something went wrong.
      if (new Set(checks.map(({ name }) => name)).size < checks.length)
        return route.fulfill({
          status: 500,
          json: { error: { code: "internal", message: "internal error" } },
        })
      server.revision++
      Object.assign(server, { runtime, checks })
      return server.dropped ? route.abort("connectionreset") : json(route, body())
    }
    const now = body()
    server.reads++
    await server.read
    await json(route, now)
  })
  await page.route("**/api/v1/deploy/7/environments/12/source", async (route) => {
    const { revision, ...sent } = route.request().postDataJSON() as typeof server.source & {
      revision: number
    }
    if (await stale(route, revision)) return
    server.revision++
    // Cleaned as it is stored, which is what the save answers with.
    server.source = { ...sent, subdirectory: sent.subdirectory.replace(/\/+$/, "") }
    const now = body()
    await server.answer
    await json(route, now)
  })
  return server
}

const sourceFields = (page: Page) => {
  const form = page.getByRole("form", { name: "Source" })
  return { branch: form.getByLabel("Branch or tag"), root: form.getByLabel("Root directory") }
}

test("what is typed while a source is saved stays, also where the server cleans what was sent", async ({
  page,
}) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  const answer = Promise.withResolvers<void>()
  await page.goto("/deploy/7/settings/general")
  const { branch, root } = sourceFields(page)
  await expect(root).toHaveValue("apps/api")

  server.answer = answer.promise
  await root.fill("apps/web/")
  await saveSettings(page)
  await branch.fill("release/1.0")
  answer.resolve()
  await expect(root).toHaveValue("apps/web")
  await expect(branch).toHaveValue("release/1.0")
  await expect(saveBar(page)).toContainText("1 unsaved change")
})

test("a second save goes out with the revision the first was answered with", async ({ page }) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  await page.goto("/deploy/7/settings/general")
  const { branch } = sourceFields(page)
  await expect(branch).toHaveValue("main")

  // Nothing is read any more from here on: the page has the first save's answer and no more.
  server.read = new Promise(() => {})
  await branch.fill("release/1.0")
  await saveSettings(page)
  await expectSaved(page)
  await branch.fill("release/2.0")
  await saveSettings(page)
  await expect.poll(() => server.source.ref).toBe("release/2.0")
  await expect(saveBar(page)).toHaveCount(0)
  await expect(branch).toHaveValue("release/2.0")
  expect(server.refused).toBe(0)
})

test("a page that is opened while a save runs shows what was saved, not what was there before", async ({
  page,
}) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  await page.goto("/deploy/7/settings/general")
  const { branch } = sourceFields(page)
  await expect(branch).toHaveValue("main")

  // The save reaches the server only after the read of the page that is opened then.
  const save = Promise.withResolvers<void>()
  await page.route("**/api/v1/deploy/7/environments/12/source", async (route) => {
    await save.promise
    await route.fallback()
  })
  await branch.fill("release/1.0")
  await saveSettings(page)
  await leave(page)
  const read = Promise.withResolvers<void>()
  const reads = server.reads
  server.read = read.promise
  await open(page, "/deploy/7/settings/general")
  // It has what it is going to say, from before the save.
  await expect.poll(() => server.reads).toBe(reads + 1)

  const saved = page.waitForResponse((response) => response.url().endsWith("/12/source"))
  save.resolve()
  await saved
  read.resolve()
  await expect(branch).toHaveValue("release/1.0")
  await expect(saveBar(page)).toHaveCount(0)

  await branch.fill("release/2.0")
  await saveSettings(page)
  await expect.poll(() => server.source.ref).toBe("release/2.0")
  expect(server.refused).toBe(0)
})

test("a page that is opened while a save runs can neither save nor discard until it is answered", async ({
  page,
}) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  await page.goto("/deploy/7/settings/general")
  const { branch } = sourceFields(page)
  await expect(branch).toHaveValue("main")

  const answer = Promise.withResolvers<void>()
  server.answer = answer.promise
  await branch.fill("release/1.0")
  await saveSettings(page)
  await leave(page)
  await open(page, "/deploy/7/settings/general")
  await expect(branch).toHaveValue("release/1.0")
  const bar = saveBar(page)
  await expect(bar).toContainText("Saving 1 change")
  await expect(bar.getByRole("button", { name: "Discard", exact: true })).toBeDisabled()
  await expect(bar.getByRole("button", { name: "Save", exact: true })).toBeDisabled()
  // The key does no more than the button. A second save would be refused: the first is stored.
  await page.keyboard.press("Control+s")

  answer.resolve()
  await expect(bar).toHaveCount(0)
  await expect(branch).toHaveValue("release/1.0")
  expect(server.source.ref).toBe("release/1.0")
  expect(server.refused).toBe(0)
  expect(server.revision).toBe(4)
})

test("a save goes out with the newest revision the page knows, also before it has read again", async ({
  page,
}) => {
  // It leaves the page twice, and each time until what was read is old.
  test.slow()
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  await page.goto("/deploy/7/settings/runtime")
  const memory = page.getByRole("form", { name: "Runtime" }).getByLabel("Memory limit")
  await memory.fill("512")
  await saveSettings(page)
  await expectSaved(page)
  await leave(page)

  // Something else of the project is saved from another page, and this one reads that.
  server.revision = 9
  const reads = server.reads
  await open(page, "/deploy/7/settings/runtime")
  await expect.poll(() => server.reads).toBeGreaterThan(reads)
  await memory.fill("768")
  await leave(page)
  server.read = new Promise(() => {})
  await open(page, "/deploy/7/settings/runtime")
  // Its fields wait for the server and have no role until then; what is typed in them can be saved.
  await expect(page.getByLabel("Memory limit")).toHaveValue("768")
  await saveSettings(page)
  await expect.poll(() => server.runtime.memoryMb).toBe(768)
  expect(server.refused).toBe(0)
})

test("a save that is refused for somebody else's change reads it, and keeps what was typed", async ({
  page,
}) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  await page.goto("/deploy/7/settings/general")
  const { branch, root } = sourceFields(page)
  await expect(root).toHaveValue("apps/api")
  server.revision++
  server.source = { ...server.source, subdirectory: "apps/web" }

  await branch.fill("release/1.0")
  await saveSettings(page)
  await expect(page.getByText("Could not update source")).toBeVisible()
  await expect(root).toHaveValue("apps/web")
  await expect(branch).toHaveValue("release/1.0")
  await expect(saveBar(page)).toContainText("1 unsaved change")
  await saveSettings(page)
  await expect.poll(() => server.source.ref).toBe("release/1.0")
  expect(server.source.subdirectory).toBe("apps/web")
  expect(server.refused).toBe(1)
})

test("the terms of a canary are not sent once somebody else has chosen another strategy", async ({
  page,
}) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "" })
  const canary = { percent: 10, durationSeconds: 600 }
  const runtime = server.runtime
  Object.assign(server, {
    runtime: { ...runtime, strategy: "canary", canary },
    domains: [{ hostname: "shop.example.com", https: true, ownership: "managed" }],
  })
  await page.goto("/deploy/7/settings/runtime")
  const percent = page.locator("#runtime-canary-percent")
  await expect(percent).toHaveValue("10")
  await percent.fill("20")
  await page.locator("#runtime-memory").fill("512")
  server.runtime = runtime
  server.revision++
  // Refused, as it was made on the plan before, and read again.
  await saveSettings(page)
  await expect(percent).toBeHidden()
  const again = page.waitForRequest(
    (request) => request.method() === "PUT" && request.url().endsWith("/configuration"),
  )
  await saveSettings(page)
  const sent = (await again).postDataJSON().runtime
  expect(sent).toMatchObject({ strategy: "blue_green", memoryMb: 512 })
  expect(sent).not.toHaveProperty("canary")
  await expectSaved(page)
})

test("a save that was stored and never answered is not added once more", async ({ page }) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  await page.goto("/deploy/7/settings/runtime")
  const checks = page.getByRole("form", { name: "Health checks" })
  await checks.getByRole("button", { name: "Add check", exact: true }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Done", exact: true }).click()
  await expect(saveBar(page)).toContainText("1 unsaved change")
  server.dropped = true
  await saveSettings(page)
  await expect(page.getByText("Could not save health checks")).toBeVisible()
  // The next read has it, and then there is nothing left to save.
  await expect(saveBar(page)).toHaveCount(0)
  expect(server.checks).toHaveLength(1)
  await expect(checks.getByRole("button", { name: /^Edit / })).toHaveCount(1)
})

for (const early of [false, true])
  test(`an edit is there when its page is opened again after somebody else's change${early ? ", and after a Save before the read" : ""}`, async ({
    page,
  }) => {
    test.slow()
    const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
    await page.goto("/deploy/7/settings/general")
    // By their labels alone: a form that waits for the server has no role.
    const branch = page.getByLabel("Branch or tag")
    const root = page.getByLabel("Root directory")
    await expect(branch).toHaveValue("main")
    await branch.fill("release/1.0")
    await leave(page)
    server.revision++
    server.source = { ...server.source, subdirectory: "apps/web" }

    const read = Promise.withResolvers<void>()
    server.read = read.promise
    await open(page, "/deploy/7/settings/general")
    await expect(branch).toHaveValue("release/1.0")
    await expect(root).toHaveValue("apps/api")
    if (early) {
      await saveSettings(page)
      await expect(page.getByText("Could not update source")).toBeVisible()
    }
    read.resolve()
    await expect(root).toHaveValue("apps/web")
    await expect(branch).toHaveValue("release/1.0")
    await expect(saveBar(page)).toContainText("1 unsaved change")

    await saveSettings(page)
    await expect.poll(() => server.source.ref).toBe("release/1.0")
    expect(server.source.subdirectory).toBe("apps/web")
    expect(server.refused).toBe(early ? 1 : 0)
  })

test("signing out while a save runs leaves no edit for the next to sign in", async ({ page }) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  await page.route("**/api/v1/auth/logout", (route) => json(route, {}))
  const answer = Promise.withResolvers<void>()
  await page.goto("/deploy/7/settings/general")
  const { branch } = sourceFields(page)
  await expect(branch).toHaveValue("main")
  const session = await page.evaluate(() =>
    fetch("/api/v1/auth/session").then((response) => response.json()),
  )
  await page.route("**/api/v1/auth/login", (route) => json(route, session))

  server.answer = answer.promise
  await branch.fill("release/1.0")
  await saveSettings(page)
  await page.getByRole("button", { name: /account menu$/ }).click()
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click()
  await expect(page).toHaveURL(/\/login/)
  const answered = page.waitForResponse((response) => response.url().endsWith("/12/source"))
  answer.resolve()
  await answered

  await page.getByLabel("Username").fill("admin")
  await page.getByLabel("Password", { exact: true }).fill("correct horse battery staple")
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page).not.toHaveURL(/\/login/)
  await open(page, "/deploy/7/settings/general")
  await expect(branch).toHaveValue("release/1.0")
  await expect(saveBar(page)).toHaveCount(0)
})

test("a change somebody else makes right after a save is shown", async ({ page }) => {
  await mockProject(page)
  let undone = false
  await page.route("**/api/v1/deploy/7/environments/12/maintenance", async (route) => {
    const put = route.request().method() === "PUT"
    if (put) undone = true
    // Somebody turns it off again before this page has read it once more.
    if (!put && undone) return json(route, { driver: "nginx", route: true, ready: true, on: false })
    return route.fallback()
  })
  await page.goto("/deploy/7/settings/domains")
  const on = page.getByRole("switch", { name: /Answer with the maintenance page/ })
  await expect(on).not.toBeChecked()
  await on.click()
  const read = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" && response.url().endsWith("/12/maintenance"),
  )
  await saveSettings(page)
  await read
  await expect(on).not.toBeChecked()
  await expect(saveBar(page)).toHaveCount(0)
})

test("so is one that leaves the setting as the page had read it before the save", async ({
  page,
}) => {
  await mockProject(page)
  const answer = Promise.withResolvers<void>()
  await page.route("**/api/v1/deploy/7/environments/12/maintenance", async (route) => {
    const on = route.request().method() === "PUT"
    if (on) await answer.promise
    // Every read says off: the first from before the save, and the next because of somebody else.
    await json(route, { driver: "nginx", route: true, ready: true, on })
  })
  const read = () =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "GET" && response.url().endsWith("/12/maintenance"),
    )
  await page.goto("/deploy/7/settings/domains")
  const on = page.getByRole("switch", { name: /Answer with the maintenance page/ })
  await on.click()
  await saveSettings(page)
  await leave(page)
  const first = read()
  await open(page, "/deploy/7/settings/domains")
  await first
  await expect(saveBar(page)).toContainText("Saving 1 change")
  answer.resolve()
  await expect(saveBar(page)).toHaveCount(0)
  await expect(on).toBeChecked()

  const next = read()
  await nextRound(page)
  await next
  await expect(on).not.toBeChecked()
  await expect(saveBar(page)).toHaveCount(0)
})

test("a switch that is put back after a save failed is no edit of what somebody else sets later", async ({
  page,
}) => {
  await mockProject(page)
  let on = false
  await page.route("**/api/v1/deploy/7/environments/12/maintenance", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 502, body: "" })
      : json(route, { driver: "nginx", route: true, ready: true, on }),
  )
  const read = () =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "GET" && response.url().endsWith("/12/maintenance"),
    )
  await page.goto("/deploy/7/settings/domains")
  const maintenance = page.getByRole("switch", { name: /Answer with the maintenance page/ })
  await expect(maintenance).not.toBeChecked()
  await maintenance.click()
  // It reads again after a failure too, and that says it was not stored.
  const again = read()
  await saveSettings(page)
  await again
  await expect(saveBar(page)).toContainText("1 unsaved change")
  await maintenance.click()
  await expect(saveBar(page)).toHaveCount(0)

  on = true
  const next = read()
  await nextRound(page)
  await next
  await expect(maintenance).toBeChecked()
  await expect(saveBar(page)).toHaveCount(0)
})

const rehearsal = {
  enabled: true,
  connectionId: 0,
  whenUnavailable: "warn" as const,
  restoreTimeoutSeconds: 600,
  maxBackupMb: 2048,
}

test("the bar and Ctrl+S wait with a remembered rehearsal, including after a failed read", async ({
  page,
}) => {
  test.slow()
  await mockProject(page, { rehearsal })
  const path = "/deploy/7/settings/build"
  await page.goto(path)
  const limit = page.locator("#rehearsal-restore")
  await limit.fill("20")
  await expect(saveBar(page)).toContainText("1 unsaved change")
  await leave(page)
  const held = Promise.withResolvers<void>()
  let down = true
  const sent: unknown[] = []
  await page.route("**/api/v1/deploy/7/environments/12/rehearsal", async (route) => {
    if (route.request().method() === "PUT") {
      sent.push(route.request().postDataJSON())
      return route.fallback()
    }
    await held.promise
    if (down) return route.fulfill({ status: 502, body: "" })
    return json(route, sent.at(-1) ?? { ...rehearsal, whenUnavailable: "block" })
  })
  await open(page, path)
  const save = saveBar(page).getByRole("button", { name: "Save", exact: true })
  await slowly(limit).toHaveValue("20")
  await expect(save).toBeDisabled()
  await expect(saveBar(page)).toContainText("waiting for the server")
  await page.keyboard.press("Control+s")
  held.resolve()
  await slowly(page.getByText("Not updating", { exact: true }).first()).toBeVisible()
  await expect(save).toBeDisabled()
  await page.keyboard.press("Control+s")
  down = false
  await slowly(page.getByRole("radio", { name: "Stop the release" })).toBeChecked()
  await expect(save).toBeEnabled()
  await expect(limit).toHaveValue("20")
  expect(sent).toEqual([])
  await saveSettings(page)
  await expectSaved(page)
  expect(sent).toEqual([{ ...rehearsal, whenUnavailable: "block", restoreTimeoutSeconds: 1200 }])
})

test("a long-open rehearsal keeps the edit on a failed check and stops for a changed policy", async ({
  page,
}) => {
  await mockProject(page, { rehearsal })
  await page.goto("/deploy/7/settings/build")
  const form = page.getByRole("form", { name: "Migration rehearsal" })
  const size = form.getByLabel("Largest backup restored")
  await size.fill("4096")
  await page.clock.setFixedTime(Date.now() + 60_000)
  const sent: unknown[] = []
  let failures = 0
  const changed = { ...rehearsal, whenUnavailable: "block", restoreTimeoutSeconds: 635 }
  await page.route("**/api/v1/deploy/7/environments/12/rehearsal", (route) => {
    if (route.request().method() === "PUT") {
      sent.push(route.request().postDataJSON())
      return route.fallback()
    }
    if (failures < 2) {
      failures++
      return route.fulfill({ status: 502, body: "" })
    }
    return json(route, sent.at(-1) ?? changed)
  })
  await saveSettings(page)
  await expect(form.getByRole("alert")).toContainText("502")
  await expect(size).toHaveValue("4096")
  expect(sent).toEqual([])
  // Both the check and the ordinary refresh after its failure were unanswered.
  await expect.poll(() => failures).toBe(2)
  await saveSettings(page)
  await expect(form.getByRole("alert")).toContainText("Somebody changed it")
  await expect(form.getByRole("radio", { name: "Stop the release" })).toBeChecked()
  await expect(size).toHaveValue("4096")
  expect(sent).toEqual([])
  await saveSettings(page)
  await expectSaved(page)
  expect(sent).toEqual([{ ...changed, maxBackupMb: 4096 }])
})

test("a scanning policy is checked even when it was just read", async ({ page }) => {
  const dashboard = await mockProject(page, { vulnerabilities: vulnerableScanReading() })
  await page.goto("/deploy/7/settings/build")
  const form = page.getByRole("form", { name: "Vulnerability scanning" })
  await form.getByRole("radio", { name: "Critical" }).click()
  const answer = await changeRead(page, "/deploy/7/environments/12/vulnerabilities", (reading) => {
    reading.policy.enabled = false
  })
  answer()
  await saveSettings(page)
  await expect(form.getByRole("alert")).toContainText("Somebody changed it")
  await expect(form.getByRole("switch")).not.toBeChecked()
  await expect(saveBar(page)).toContainText("1 unsaved change")
  expect(dashboard.actions().filter((action) => action.startsWith("vulnerabilities:"))).toEqual([])
})

test("saving the window does not replace somebody else's rollback thresholds", async ({ page }) => {
  const dashboard = await mockProject(page)
  await page.goto("/deploy/7/settings/runtime")
  const form = page.getByRole("form", { name: "Rollback watch" })
  await form.getByLabel("Window").fill("25")
  const answer = await changeRead(page, "/deploy/7/environments/12/rollback-watch", (reading) => {
    reading.policy.minRequests = 100
  })
  answer()
  await saveSettings(page)
  await expect(form.getByRole("alert")).toContainText("Somebody changed it")
  await expect(form.getByLabel("Requests before deciding")).toHaveValue("100")
  await expect(form.getByLabel("Window")).toHaveValue("25")
  expect(dashboard.actions()).not.toContain("rollback-policy")
})

test("a refusal while rollback terms are checked stops the save and keeps the edit", async ({
  page,
}) => {
  const dashboard = await mockProject(page)
  await page.goto("/deploy/7/settings/runtime")
  const form = page.getByRole("form", { name: "Rollback watch" })
  const requests = form.getByLabel("Requests before deciding")
  await requests.fill("33")
  const path = "/api/v1/deploy/7/environments/12/rollback-watch"
  const before = await page.evaluate(
    (path) => fetch(path).then((response) => response.json()),
    path,
  )
  const current = { ...before, policy: { ...before.policy, windowSeconds: 601 } }
  const first = Promise.withResolvers<void>()
  let reads = 0
  await page.route(`**${path}`, async (route) => {
    if (dashboard.actions().includes("rollback-policy")) return route.fallback()
    if (++reads === 1) {
      await first.promise
      return json(route, before)
    }
    if (reads === 2)
      return route.fulfill({
        status: 404,
        json: { error: { code: "missing", message: "Environment not found." } },
      })
    return json(route, current)
  })

  await saveSettings(page)
  await expect.poll(() => reads).toBe(1)
  await nextRound(page)
  await expect(page.locator("#rollback-watch").getByRole("status")).toContainText(
    "Could not read the rollback terms",
  )
  first.resolve()
  await expect(requests).toHaveValue("33")
  await expect(form).toContainText("601 seconds")
  await expect(saveBar(page)).toContainText("1 unsaved change")
  expect(dashboard.actions()).not.toContain("rollback-policy")

  // Both server windows round to ten minutes. The reviewed one must keep the extra second.
  const sent = page.waitForRequest(
    (request) => request.method() === "PUT" && request.url().endsWith("/rollback-policy"),
  )
  await saveSettings(page)
  expect((await sent).postDataJSON()).toMatchObject({ minRequests: 33, windowSeconds: 601 })
  await expectSaved(page)
})

test("an incomplete rollback reading offers a retry instead of editable default terms", async ({
  page,
}) => {
  const dashboard = await mockProject(page)
  await page.route(
    "**/api/v1/deploy/7/environments/12/rollback-watch",
    (route) => json(route, { policy: { keepWarm: false } }),
    { times: 1 },
  )
  await page.goto("/deploy/7/settings/runtime")
  const section = page.locator("#rollback-watch")
  await expect(section.getByRole("alert")).toContainText("Could not read the rollback terms")
  await expect(section.getByRole("switch")).toHaveCount(0)
  await section.getByRole("button", { name: "Try again" }).click()
  await expect(section.getByLabel("Window")).toHaveValue("10")
  expect(dashboard.actions()).not.toContain("rollback-policy")
})

test("a form with no round of its own reads again when its save was never answered", async ({
  page,
}) => {
  await mockProject(page)
  let policy = {
    enabled: false,
    connectionId: 0,
    whenUnavailable: "stop",
    restoreTimeoutSeconds: 600,
    maxBackupMb: 1024,
  }
  await page.route("**/api/v1/deploy/7/environments/12/rehearsal", (route) => {
    if (route.request().method() === "GET") return json(route, policy)
    policy = route.request().postDataJSON() as typeof policy
    return route.abort("connectionreset")
  })
  await page.goto("/deploy/7/settings/build")
  const rehearse = page.getByRole("switch", { name: /Rehearse release tasks/ })
  await expect(rehearse).not.toBeChecked()
  await rehearse.click()
  await saveSettings(page)
  await expect(page.getByText("Could not save the rehearsal terms")).toBeVisible()
  await expect(saveBar(page)).toHaveCount(0)
  await expect(rehearse).toBeChecked()
  expect(policy.enabled).toBe(true)
})

for (const heard of [true, false])
  test(`two checks that two people add under the same first name are both kept${heard ? "" : ", also where the refusal never arrived"}`, async ({
    page,
  }) => {
    const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
    await page.goto("/deploy/7/settings/runtime")
    const checks = page.getByRole("form", { name: "Health checks" })
    await checks.getByRole("button", { name: "Add check", exact: true }).click()
    const sheet = page.getByRole("dialog")
    const name = await sheet.getByLabel("Health check 1 name").inputValue()
    await sheet.getByRole("button", { name: "Done", exact: true }).click()

    const theirs = {
      name,
      kind: "http",
      phase: "readiness",
      required: true,
      config: { path: "/theirs" },
    }
    server.revision++
    server.checks = [theirs]
    server.dropped = !heard
    await saveSettings(page)
    await expect(page.getByText("Could not save health checks")).toBeVisible()
    const rows = checks.getByRole("button", { name: /^Edit / })
    await expect(rows).toHaveCount(2)
    await expect(saveBar(page)).toContainText("1 unsaved change")
    server.dropped = false

    // The server keeps one of a name, so the one that is not saved yet has to have another.
    await expect(checks.getByRole("alert")).toHaveText("Another check has this name.")
    await expect(saveBar(page).getByRole("button", { name: "Save", exact: true })).toBeDisabled()
    await expect(saveBar(page)).toContainText(name)
    await rows.last().click()
    await sheet.getByLabel("Health check 2 name").fill("Mine")
    await expect(sheet.getByRole("alert")).toHaveCount(0)
    await sheet.getByRole("button", { name: "Done", exact: true }).click()
    await saveSettings(page)
    await expect(saveBar(page)).toHaveCount(0)
    expect(server.checks).toHaveLength(2)
    expect(server.checks).toContainEqual(theirs)
    expect(server.checks.map((check) => check.name)).toContain("Mine")
  })

test("a second check that is added has a name of its own", async ({ page }) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  await page.goto("/deploy/7/settings/runtime")
  const checks = page.getByRole("form", { name: "Health checks" })
  for (let n = 0; n < 2; n++) {
    await checks.getByRole("button", { name: "Add check", exact: true }).click()
    await page.getByRole("dialog").getByRole("button", { name: "Done", exact: true }).click()
  }
  await saveSettings(page)
  await expect(saveBar(page)).toHaveCount(0)
  expect(server.checks.map((check) => check.name)).toEqual(["Readiness check", "Readiness check 2"])
})

test("a switch that is put back while only one of its form's two reads is there stays put back", async ({
  page,
}) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  server.domains = [{ hostname: "api.example.com", https: true, ownership: "managed" }]
  await page.goto("/deploy/7/settings/runtime")
  const keeps = page.getByRole("switch", { name: /^Keep each visitor on the release/ })
  await expect(keeps).not.toBeChecked()

  // Stored and never answered. The terms beside it are read again at once, and the plan later.
  server.dropped = true
  const plan = Promise.withResolvers<void>()
  await keeps.click()
  const reads = server.reads
  server.read = plan.promise
  const terms = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" && response.url().endsWith("/rollback-watch"),
  )
  await saveSettings(page)
  await terms
  await expect(page.getByText("Could not save the rollback terms")).toBeVisible()
  await expect.poll(() => server.reads).toBeGreaterThan(reads)
  await keeps.click()
  await expect(saveBar(page)).toHaveCount(0)

  plan.resolve()
  await expect(saveBar(page)).toContainText("1 unsaved change")
  await expect(keeps).not.toBeChecked()
  server.dropped = false
  await saveSettings(page)
  await expect(saveBar(page)).toHaveCount(0)
  expect(server.runtime).not.toHaveProperty("skewProtection", true)
})

test("somebody else's rollback terms are shown also where the plan could not be read after a save", async ({
  page,
}) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  const policy = {
    keepWarm: true,
    windowSeconds: 600,
    automatic: true,
    errorRateMargin: 5,
    latencyFactor: 2,
    minRequests: 50,
  }
  await page.route("**/api/v1/deploy/7/environments/12/rollback-watch", (route) =>
    json(route, { policy }),
  )
  await page.route("**/api/v1/deploy/7/environments/12/rollback-policy", (route) =>
    json(route, Object.assign(policy, route.request().postDataJSON())),
  )
  await page.goto("/deploy/7/settings/runtime")
  const minutes = page.locator("#rollback-watch").getByLabel("Window")
  await expect(minutes).toHaveValue("10")
  let failed = 0
  await page.route(configuration, (route) => {
    if (route.request().method() !== "GET" || failed > 0) return route.fallback()
    failed++
    return route.fulfill({ status: 502, body: "" })
  })
  await minutes.fill("20")
  await saveSettings(page)
  await expect(saveBar(page)).toHaveCount(0)
  await expect.poll(() => failed).toBe(1)
  expect(policy.windowSeconds).toBe(1200)

  const reads = server.reads
  policy.windowSeconds = 2700
  await nextRound(page)
  await expect(minutes).toHaveValue("45")
  expect(server.reads).toBe(reads + 1)
})

/** The General page of a project with staging, and the one policy two of its forms write. */
async function mockPolicy(page: Page) {
  await mockProject(page)
  const now = new Date().toISOString()
  const environment = { slug: "production", desiredRevision: 3, liveReleaseId: 20, createdAt: now }
  await page.route("**/api/v1/deploy/7/environments", (route) =>
    json(route, [
      { ...environment, id: 12, name: "Production", kind: "production" },
      { ...environment, id: 13, name: "Staging", slug: "staging", kind: "staging" },
    ]),
  )
  const server = {
    policy: {
      automatic: true,
      commitStatuses: true,
      promotionOnly: false,
      watchInclude: [] as string[],
      watchExclude: [] as string[],
      revision: 1,
    },
    refused: 0,
    /** Waited for before a read leaves the server, and what is waited for once a save is stored. */
    read: Promise.resolve(),
    then: Promise.resolve(),
  }
  await page.route("**/api/v1/deploy/7/environments/12/git-watch", async (route) => {
    await server.read
    await json(route, {
      automatic: true,
      branch: "main",
      status: "watching",
      intervalSeconds: 5,
      policy: server.policy,
    })
  })
  await page.route("**/api/v1/deploy/7/environments/12/git-policy", (route) => {
    const sent = route.request().postDataJSON() as typeof server.policy
    if (sent.revision !== server.policy.revision) {
      server.refused++
      return route.fulfill({
        status: 409,
        json: { error: { code: "revision_conflict", message: "The policy changed." } },
      })
    }
    server.policy = { ...server.policy, ...sent, revision: server.policy.revision + 1 }
    server.read = server.then
    return json(route, server.policy)
  })
  await page.goto("/deploy/7/settings/general")
  const automatic = page
    .getByRole("form", { name: "Automatic deployment" })
    .getByRole("switch", { name: /Deploy automatically/ })
  const only = page
    .getByRole("form", { name: "Promotion" })
    .getByRole("switch", { name: "Take only promotions from staging" })
  return { server, automatic, only }
}

test("Automatic deployment and Promotion are one policy, and one Save writes both", async ({
  page,
}) => {
  const { server, automatic, only } = await mockPolicy(page)
  await automatic.click()
  await only.click()
  await expect(saveBar(page)).toContainText("2 unsaved changes")
  await saveSettings(page)
  await expectSaved(page)
  expect(server.policy).toMatchObject({ automatic: false, promotionOnly: true, revision: 3 })

  // And again at once, before the page has read the policy by itself.
  await automatic.click()
  await saveSettings(page)
  await expect
    .poll(() => server.policy)
    .toMatchObject({ automatic: true, promotionOnly: true, revision: 4 })
  expect(server.refused).toBe(0)
})

test("a policy somebody else changed right after a save is shown before it is written over", async ({
  page,
}) => {
  const { server, automatic } = await mockPolicy(page)
  const read = Promise.withResolvers<void>()
  await expect(automatic).toBeChecked()
  // Not before the first save: it asks for the policy once more where what it has is not new.
  server.then = read.promise
  await automatic.click()
  await saveSettings(page)
  await expectSaved(page)

  // The page has only the answer to its own save when the next is pressed.
  server.policy = { ...server.policy, watchInclude: ["services/api/**"], revision: 3 }
  await automatic.click()
  await saveSettings(page)
  read.resolve()
  await expect(page.getByText("Could not save deployment policy")).toBeVisible()
  await expect(page.getByLabel("Include paths")).toHaveValue("services/api/**")
  await expect(automatic).toBeChecked()
  await expect(saveBar(page)).toContainText("1 unsaved change")
  expect(server.policy).toMatchObject({ automatic: false, revision: 3 })

  await saveSettings(page)
  await expect
    .poll(() => server.policy)
    .toMatchObject({ automatic: true, watchInclude: ["services/api/**"], revision: 4 })
  expect(server.refused).toBe(0)
})

test("a backup row that is put in is nothing of the one that was taken out", async ({ page }) => {
  await mockProject(page, { normalized: true, showcase: true })
  await page.goto("/deploy/7/settings/databases")
  const rows = page.getByRole("form", { name: "Backups & volumes" })
  const picker = rows.getByRole("combobox", { name: "Backup job" })
  await expect(rows.getByRole("link", { name: /^Open the backup job/ }).first()).toBeVisible()
  await expect(picker).toHaveCount(0)
  await rows
    .getByRole("button", { name: /^More actions for/ })
    .last()
    .click()
  await page.getByRole("menuitem", { name: "Change job" }).click()
  await expect(picker).toBeVisible()
  await rows.getByRole("button", { name: "Remove backup dependency" }).click()
  await expect(picker).toHaveCount(0)

  await rows.getByRole("button", { name: "Add backup", exact: true }).click()
  await picker.click()
  await page.getByRole("option").first().click()
  // Chosen, so it is the job's card.
  await expect(picker).toHaveCount(0)
  await expect(rows.getByRole("link", { name: /^Open the backup job/ }).last()).toBeVisible()
})
