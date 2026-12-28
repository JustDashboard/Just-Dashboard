import { expect, test, type Page } from "@playwright/test"
import { iso, json, mockHost, now, user } from "./host-fixture"
import { risen } from "./risen"
import { expectPressBox } from "./press-box"

/**
 * The host's Alerts page under Metrics: rules over the machine's own readings,
 * drawn as the proxy's Alerts page is, under a line that says what they are
 * doing now and carries the page's verbs. Served by the host fixture, with
 * the alert routes answered here.
 */

const rule = (id: number, kind: string, params: object, more: object = {}) => ({
  id,
  kind,
  params,
  channels: [],
  enabled: true,
  createdAt: iso(now),
  updatedAt: iso(now),
  ...more,
})

/**
 * Four rules in the four states a row has: firing, unjudged, watching, paused.
 * The last pass is ten minutes before the fixture's clock, well past the 45
 * seconds inside which the page says "just now".
 */
const everyState = {
  intervalSeconds: 60,
  metrics: true,
  lastPass: iso(now - 600_000),
  rules: [
    rule(1, "container_down", { minutes: 2 }),
    rule(
      2,
      "cpu_high",
      { threshold: 90, minutes: 10 },
      { channels: [1], unjudged: "Only 3 of the 10 minutes it averages are recorded so far." },
    ),
    rule(3, "disk_filling", { threshold: 85 }),
    rule(4, "backup_failed", {}, { enabled: false }),
  ],
  subjects: [
    {
      ruleId: 1,
      kind: "container_down",
      subject: "shop-api-1",
      label: "shop-api-1",
      detail: "It exited with code 1.",
      state: "firing",
      since: iso(now - 300_000),
      muted: false,
    },
  ],
  history: [],
}

const nothing = { rules: [], subjects: [], history: [], intervalSeconds: 60, metrics: true }

const identity = (page: Page) => page.locator("[data-slot=host-identity]")

const slack = {
  id: 1,
  name: "#ops",
  kind: "slack",
  url: "",
  target: "hooks.slack.com/services/T0",
  events: [],
  enabled: true,
  createdAt: iso(now),
  updatedAt: iso(now),
}

test("an administrator reaches Alerts from Metrics and adds a disk and a container rule", async ({
  page,
}) => {
  await mockHost(page)
  const rules: Array<Record<string, unknown>> = []
  const created: Array<Record<string, unknown>> = []
  await page.route("**/api/v1/system/alerts", (route) =>
    json(route, { rules, subjects: [], history: [], intervalSeconds: 60, metrics: true }),
  )
  await page.route("**/api/v1/deploy/notifications", (route) => json(route, []))
  await page.route("**/api/v1/system/alerts/rules", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>
    created.push(body)
    const rule = { id: rules.length + 1, createdAt: iso(now), updatedAt: iso(now), ...body }
    rules.push(rule)
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify(rule),
    })
  })

  await page.goto("/metrics")
  // Metrics' first render, its charts, holds the main thread for seconds on
  // a busy host, and a press made during it is handled only after it; its
  // first reading is waited for as metrics-ui.spec.ts waits for it, so the
  // waits after the press measure the Alerts page and not Metrics.
  await expect(page.getByText("CPU 97%", { exact: true })).toBeVisible({ timeout: 20_000 })
  await page.locator("[data-slot='host-identity']").getByRole("link", { name: "Alerts" }).click()
  await expect(page).toHaveURL(/\/metrics\/alerts$/)
  const sheet = page.getByRole("region", { name: "Rules", exact: true })
  await expect(identity(page)).toContainText("checked every minute")

  await page.getByRole("button", { name: "Add rule" }).click()
  let form = page.getByRole("dialog", { name: "Add alert" })
  await form.getByRole("radio", { name: /Disk filling up/ }).click()
  // A disk has a line and no minutes.
  await expect(form.getByLabel("Averaged over")).toHaveCount(0)
  await form.getByLabel("At or above").fill("101")
  await form.getByRole("button", { name: "Add alert" }).click()
  await expect(form.getByText("The line is a percentage between 10 and 99.")).toBeVisible()
  expect(created).toHaveLength(0)
  await form.getByLabel("At or above").fill("85")
  await form.getByRole("button", { name: "Add alert" }).click()
  await expect(sheet.getByText("Disk filling up", { exact: true })).toBeVisible()
  expect(created.at(-1)).toMatchObject({
    kind: "disk_filling",
    params: { threshold: 85 },
    channels: [],
  })

  await page.getByRole("button", { name: "Add rule" }).click()
  form = page.getByRole("dialog", { name: "Add alert" })
  await form.getByRole("radio", { name: /Container down/ }).click()
  await expect(form.getByLabel("At or above")).toHaveCount(0)
  await form.getByLabel("Down for").fill("5")
  await form.getByRole("button", { name: "Add alert" }).click()
  await expect(sheet.getByText("Container down", { exact: true })).toBeVisible()
  expect(created.at(-1)).toMatchObject({ kind: "container_down", params: { minutes: 5 } })
})

test("the page says what is watched, leads with what fires and says what it cannot judge", async ({
  page,
}) => {
  await mockHost(page)
  const tested: string[] = []
  const rules = [
    {
      id: 1,
      kind: "container_down",
      params: { minutes: 2 },
      channels: [],
      enabled: true,
      createdAt: iso(now),
      updatedAt: iso(now),
    },
    {
      id: 2,
      kind: "cpu_high",
      params: { threshold: 90, minutes: 10 },
      channels: [1],
      enabled: true,
      createdAt: iso(now),
      updatedAt: iso(now),
      unjudged: "Only 3 of the 10 minutes it averages are recorded so far.",
    },
  ]
  await page.route("**/api/v1/system/alerts", (route) =>
    json(route, {
      intervalSeconds: 60,
      metrics: true,
      lastPass: iso(now),
      rules,
      subjects: [
        {
          ruleId: 1,
          kind: "container_down",
          subject: "shop-api-1",
          label: "shop-api-1",
          detail: "It exited with code 1.",
          state: "firing",
          since: iso(now - 300_000),
          muted: false,
        },
      ],
      history: [
        {
          id: 1,
          ruleId: 1,
          kind: "container_down",
          subject: "shop-api-1",
          label: "shop-api-1",
          event: "host.alert.firing",
          detail: "It exited with code 1.",
          delivered: 1,
          failed: 0,
          muted: false,
          test: false,
          createdAt: iso(now - 240_000),
        },
      ],
    }),
  )
  await page.route("**/api/v1/deploy/notifications", (route) => json(route, [slack]))
  await page.route("**/api/v1/system/alerts/rules/*/test", async (route) => {
    tested.push(new URL(route.request().url()).pathname)
    await json(route, { delivered: 1, failed: 0 })
  })

  // Metrics counts what fires beside the way to it. The count is drawn in
  // the page's first render, after its charts: the alerts answer arrives in
  // about a second, and on a loaded host the main thread is then busy for
  // seconds more (3.6 s of long tasks between the answer and the count here,
  // 20 s with the processor throttled sixfold), so it is waited for as the
  // page's first reading is in metrics-ui.spec.ts.
  await page.goto("/metrics")
  await expect(page.getByRole("link", { name: "Alerts, 1 firing" })).toBeVisible({
    timeout: 20_000,
  })

  await page.goto("/metrics/alerts")
  const watched = page.getByRole("region", { name: "What the rules watch" })
  await expect(watched).toContainText("1 firing")
  // Containers are marked as Docker. What the rules watch was wired to the channels told until
  // 0.9.22 (#721); it is a reading line an area now.
  await expect(watched.locator("img[src='/logos/docker.svg']")).toHaveCount(1)
  await expect(page.locator("[data-slot='wire-flow']")).toHaveCount(0)
  const firing = page.getByRole("region", { name: "Firing" })
  await expect(firing.getByText("It exited with code 1.")).toBeVisible()
  await expect(firing.getByRole("button", { name: "Mute shop-api-1" })).toBeVisible()
  await expect(firing.getByRole("link", { name: "shop-api-1" })).toHaveAttribute(
    "href",
    "/docker/containers/shop-api-1",
  )
  await expect(page.getByRole("list", { name: "Alert history" })).toContainText("told 1 channel")

  // A rule that cannot be judged says so, rather than looking quiet.
  const rulesList = page.getByRole("list", { name: "Alert rules" })
  await expect(rulesList.getByText("Cannot judge")).toBeVisible()
  await expect(rulesList.getByText(/Only 3 of the 10 minutes/)).toBeVisible()

  // A rule's test goes to its channels from its menu.
  await page.getByRole("button", { name: /Actions for CPU high/ }).click()
  await page.getByRole("menuitem", { name: "Send test" }).click()
  await expect.poll(() => tested).toEqual(["/api/v1/system/alerts/rules/2/test"])

  // A rule is a row that opens its form.
  await page.getByRole("button", { name: "Edit Container down" }).click()
  const form = page.getByRole("dialog", { name: "Edit alert" })
  await expect(form.getByLabel("Down for")).toHaveValue("2")
})

test("mutes keep live readings in order and a failed refresh keeps the last complete list", async ({
  page,
}) => {
  await mockHost(page)
  const live = everyState.subjects[0]
  const reading = (name: string, state: string, muted: boolean) => ({
    ...live,
    subject: name,
    label: name,
    state,
    muted,
  })
  let stale = false
  await page.route("**/api/v1/system/alerts", (route) =>
    stale
      ? route.fulfill({ status: 503, json: { error: { message: "Could not refresh" } } })
      : json(route, {
          ...everyState,
          subjects: [
            reading("starting", "pending", true),
            live,
            reading("stopped", "firing", true),
            reading("restarted", "quiet", true),
          ],
          history: [
            {
              ...live,
              id: 89,
              ruleId: 87,
              kind: "retired_check",
              event: "host.alert.recovered",
              createdAt: iso(now),
              delivered: 1,
              failed: 0,
            },
          ],
        }),
  )
  await page.route("**/api/v1/deploy/notifications", (route) => json(route, [slack]))
  await page.route("**/api/v1/system/alerts/mutes", async (route) => {
    stale = true
    await json(route, {})
  })
  await page.goto("/metrics/alerts")
  const active = page.getByRole("list", { name: "Firing", exact: true }).getByRole("listitem")
  await expect(active).toContainText(["shop-api-1", "stopped", "starting"])
  await expect(identity(page)).toContainText("1 firing")
  await expect(identity(page)).not.toContainText("holding")
  const history = page.getByRole("list", { name: "Alert history" })
  await expect(history).toContainText("retired_check (rule removed)")
  await expect(history).toContainText("Resolved")
  const muted = page.getByRole("list", { name: "Muted", exact: true })
  await expect(muted.getByRole("listitem")).toHaveCount(1)
  const change = page.waitForRequest("**/api/v1/system/alerts/mutes")
  const refused = page.waitForResponse(
    (response) => response.status() === 503 && response.url().endsWith("/system/alerts"),
  )
  await muted.getByRole("button", { name: "Unmute restarted" }).click()
  expect((await change).postDataJSON()).toEqual({ ruleId: 1, subject: "restarted", muted: false })
  await refused
  await expect(muted).toContainText("restarted")
  await expect(active).toContainText(["shop-api-1", "stopped", "starting"])
  await expect(history).toContainText("retired_check (rule removed)")

  // At double text the mark and Mute used to squeeze the name to a column one letter wide.
  await page.setViewportSize({ width: 320, height: 844 })
  await page.addStyleTag({ content: "html { font-size: 200% }" })
  const first = active.first()
  const name = first.getByText("shop-api-1", { exact: true })
  await expect(name).toBeVisible()
  expect(await name.evaluate((node) => node.getClientRects().length)).toBeLessThanOrEqual(2)
  expect(await first.evaluate((row) => row.scrollWidth <= row.clientWidth)).toBe(true)
})

test("a channel no rule tells says so on its own row", async ({ page }) => {
  await mockHost(page)
  const rule = {
    id: 1,
    kind: "cpu_high",
    params: { threshold: 90, minutes: 10 },
    // Named to one channel, so the other is told nothing.
    channels: [1],
    enabled: true,
    createdAt: iso(now),
    updatedAt: iso(now),
  }
  await page.route("**/api/v1/system/alerts", (route) =>
    json(route, {
      intervalSeconds: 60,
      metrics: true,
      lastPass: iso(now),
      rules: [rule],
      subjects: [],
      history: [],
    }),
  )
  await page.route("**/api/v1/deploy/notifications", (route) =>
    json(route, [slack, { ...slack, id: 2, name: "On-call mail", kind: "email" }]),
  )
  await page.goto("/metrics/alerts")
  const channels = page.getByRole("list", { name: "Notification channels" })
  const told = channels.getByRole("listitem").filter({ hasText: "#ops" })
  const untold = channels.getByRole("listitem").filter({ hasText: "On-call mail" })
  // The wiring picture said this on the channel's wire until 0.9.22 (#721).
  await expect(untold.getByText("No rule tells it")).toBeVisible()
  await expect(told).toBeVisible()
  await expect(told.getByText("No rule tells it")).toHaveCount(0)
})

test("no channel is called untold while the rules are still being read", async ({ page }) => {
  await mockHost(page)
  let answer: () => void = () => {}
  const held = new Promise<void>((done) => (answer = done))
  await page.route("**/api/v1/system/alerts", async (route) => {
    await held
    await json(route, {
      intervalSeconds: 60,
      metrics: true,
      lastPass: iso(now),
      rules: [],
      subjects: [],
      history: [],
    })
  })
  await page.route("**/api/v1/deploy/notifications", (route) => json(route, [slack]))
  await page.goto("/metrics/alerts")
  const channels = page.getByRole("list", { name: "Notification channels" })
  await expect(channels.getByRole("listitem").filter({ hasText: "#ops" })).toBeVisible()
  await expect(channels.getByText("No rule tells it")).toHaveCount(0)
  // Once read, with no rule at all, the channel is told nothing and says so.
  answer()
  await expect(channels.getByText("No rule tells it")).toBeVisible()
})

test("the page opens on what the rules are doing, with its verbs on that line", async ({
  page,
}) => {
  await mockHost(page)
  let checks = 0
  await page.route("**/api/v1/system/alerts", (route) => json(route, everyState))
  await page.route("**/api/v1/deploy/notifications", (route) =>
    json(route, [slack, { ...slack, id: 2, name: "On-call mail", kind: "email", enabled: false }]),
  )
  await page.route("**/api/v1/system/alerts/evaluate", async (route) => {
    checks++
    await json(route, everyState)
  })
  // The line says how long ago the rules were checked, and `now` is the
  // moment this file was loaded: a fresh worker read "just now" and one a
  // few minutes old "3m 20s ago". The page reads the fixture's own clock.
  await page.clock.setFixedTime(new Date(now))
  await page.goto("/metrics/alerts")
  const line = identity(page)
  await expect(line).toHaveAttribute("data-layout", "project")
  await expect(line.getByText("Host alerts", { exact: true })).toBeVisible()
  await expect(line.getByText("1 firing", { exact: true })).toHaveClass(/text-destructive/)
  await expect(line).toContainText("3 rules on, 1 paused")
  await expect(line).toContainText("telling 1 channel of 2")
  await expect(line).toContainText("checked 10m ago, every minute")
  // One command on the line; Check now is behind the menu, and neither
  // stands on a section's line any more.
  await expect(line.getByRole("button", { name: "Add rule" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Add rule" })).toHaveCount(1)
  await expect(page.getByRole("button", { name: "Check now" })).toHaveCount(0)
  await line.getByRole("button", { name: "Alert actions" }).click()
  await page.getByRole("menuitem", { name: "Check now" }).click()
  await expect.poll(() => checks).toBe(1)
  // The line is the page's first block, over what the rules watch, and no tile row.
  const first = (await line.boundingBox())!
  const watched = (await page.getByRole("region", { name: "What the rules watch" }).boundingBox())!
  expect(first.y).toBeLessThan(watched.y)
  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
})

for (const width of [1280, 390]) {
  test(`a rule's row is one height in every state at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockHost(page)
    await page.route("**/api/v1/system/alerts", (route) => json(route, everyState))
    await page.route("**/api/v1/deploy/notifications", (route) => json(route, [slack]))
    await page.goto("/metrics/alerts")
    const rows = page.getByRole("list", { name: "Alert rules" }).locator(":scope > li")
    await expect(rows).toHaveCount(4)
    // Why a rule cannot be judged is on its line, not under it.
    await expect(rows.nth(1)).toContainText("Only 3 of the 10 minutes")
    await expect(rows.nth(1)).toContainText("Cannot judge")
    await expect(rows.nth(3)).toContainText("Paused")
    await risen(page)
    const boxes = await rows.evaluateAll((all) => all.map((row) => row.getBoundingClientRect()))
    expect(new Set(boxes.map((box) => box.height)).size).toBe(1)
    // Each row starts one row and one gap under the row before it.
    const steps = boxes.slice(1).map((box, index) => box.y - boxes[index].y)
    expect(new Set(steps).size).toBe(1)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false)
  })

  test(`the page holds its shape while the rules are read at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockHost(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/system/alerts", async (route) => {
      await held
      await json(route, nothing)
    })
    await page.route("**/api/v1/deploy/notifications", (route) => json(route, []))
    await page.goto("/metrics/alerts")
    const line = identity(page)
    const watched = page.getByRole("region", { name: "What the rules watch" })
    const blocks = [
      line,
      watched,
      page.getByRole("region", { name: "Firing" }),
      page.getByRole("region", { name: "Rules", exact: true }),
    ]
    await expect(line.locator("[data-slot=skeleton]").first()).toBeVisible()
    await expect(watched).toBeVisible()
    await risen(page)
    const measure = () =>
      Promise.all(
        blocks.map(async (block) => {
          const box = (await block.boundingBox())!
          return { y: Math.round(box.y), height: Math.round(box.height) }
        }),
      )
    const before = await measure()
    release()
    await expect(line.getByText("No rules", { exact: true })).toBeVisible()
    await risen(page)
    const after = await measure()
    // The line, what the rules watch and Firing stand where they stood; Rules starts
    // where it started (its templates are taller than the rows it waited as).
    expect(after.slice(0, 3)).toEqual(before.slice(0, 3))
    expect(after[3].y).toBe(before[3].y)
  })
}

test("with no rule the page offers what can be watched, a name and one fact each", async ({
  page,
}) => {
  await mockHost(page)
  await page.route("**/api/v1/system/alerts", (route) => json(route, nothing))
  await page.route("**/api/v1/deploy/notifications", (route) => json(route, []))
  await page.goto("/metrics/alerts")
  const rules = page.getByRole("region", { name: "Rules", exact: true })
  const cards = rules.getByRole("group", { name: "Rules to add" }).getByRole("button")
  await expect(cards).toHaveCount(8)
  await expect(cards.first()).toHaveText(/CPU high\s*90% or more over 10 min/)
  await expect(cards.nth(2)).toHaveText(/Disk filling up\s*90% of space or inodes/)
  // The paragraph over them, and the two sentences on each card, are gone.
  await expect(rules.locator("p")).toHaveCount(0)
  await expect(page.getByText(/Nobody is told when the CPU/)).toHaveCount(0)
  await expect(page.getByText(/so one spike is not an alert/)).toHaveCount(0)
  const heights = await cards.evaluateAll((all) =>
    all.map((card) => card.getBoundingClientRect().height),
  )
  expect(new Set(heights).size).toBe(1)
  // A card opens the form on its kind.
  await cards.nth(2).click()
  const form = page.getByRole("dialog", { name: "Add alert" })
  // The kind is one choice of the set, a named radiogroup.
  await expect(
    form
      .getByRole("radiogroup", { name: "Alert kind" })
      .getByRole("radio", { name: /Disk filling up/ }),
  ).toHaveAttribute("aria-checked", "true")
  await form.getByRole("button", { name: "Cancel" }).click()

  // Nothing told and nobody to tell are each said with a mark and a way on.
  const channels = page.getByRole("region", { name: "Channels" })
  for (const logo of ["slack", "discord", "telegram"]) {
    await expect(channels.locator(`img[src="/logos/${logo}.svg"]`)).toBeVisible()
  }
  await expect(channels).toContainText("No channels yet")
  await expect(channels.getByRole("link", { name: "Add a channel" })).toHaveAttribute(
    "href",
    "/deploy/notifications",
  )
  await expect(
    page.getByRole("region", { name: "Recently told" }).locator("[data-slot=empty-state]"),
  ).toContainText("Nothing told yet")
})

test.describe("host alert states on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
  test("no rules, watching and firing lead to different actions", async ({ page }) => {
    await mockHost(page)
    const watching = { ...nothing, rules: [everyState.rules[0]] }
    const firing = { ...watching, subjects: everyState.subjects }
    let state: object = nothing
    await page.route("**/api/v1/system/alerts", (route) => json(route, state))
    await page.route("**/api/v1/deploy/notifications", (route) => json(route, [slack]))
    await page.goto("/metrics/alerts")
    const issues = page.getByRole("region", { name: "Firing" })
    const add = identity(page).getByRole("button", { name: "Add rule" })
    await expect(identity(page)).toContainText("No rules")
    await expect(issues).toContainText("No rules yet")
    await expectPressBox(add)

    state = watching
    await page.reload()
    await expect(identity(page)).toContainText("Watching")
    await expect(issues).toContainText("Nothing is firing")
    await expect(page.getByRole("region", { name: "What the rules watch" })).toContainText(
      "1 rule, all quiet",
    )

    state = firing
    await page.reload()
    await expect(identity(page)).toContainText("1 firing")
    const resource = issues.getByRole("link", { name: "shop-api-1" })
    const mute = issues.getByRole("button", { name: "Mute shop-api-1" })
    await resource.scrollIntoViewIfNeeded()
    await expectPressBox(resource)
    await expectPressBox(mute)
    await resource.tap()
    await expect(page).toHaveURL(/\/docker\/containers\/shop-api-1$/)
  })
})

test("an account that is not an administrator is told so, and the server is not asked", async ({
  page,
}) => {
  await mockHost(page)
  const asked: string[] = []
  page.on("request", (request) => asked.push(new URL(request.url()).pathname))
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/metrics/alerts")
  const state = page.locator("[data-slot=empty-state]")
  await expect(state).toContainText("Alerts are an administrator's")
  await expect(state.getByRole("link", { name: "Back to Metrics" })).toHaveAttribute(
    "href",
    "/metrics",
  )
  await expect(page.getByRole("button", { name: "Add rule" })).toHaveCount(0)
  await expect(page.locator("[data-slot=error-state]")).toHaveCount(0)
  expect(asked).not.toContain("/api/v1/system/alerts")
  expect(asked).not.toContain("/api/v1/deploy/notifications")
})

test("an external heartbeat works without host rules or channels and keeps its ping URL private", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 })
  await mockHost(page)
  const off = { configured: false, enabled: false, intervalSeconds: 60 }
  let heartbeat: typeof off & { lastAttempt?: string; lastSuccess?: string; error?: string } = off
  const changes: unknown[] = []
  const secret = "https://monitor.example/check/fake-secret?token=private"
  await page.route("**/api/v1/account/sessions", (route) =>
    json(route, [{ current: true, authMethod: "password" }]),
  )
  await page.route("**/api/v1/deploy/notifications", (route) => json(route, []))
  await page.route("**/api/v1/system/alerts", (route) => json(route, { ...nothing, heartbeat }))
  await page.route("**/api/v1/system/alerts/heartbeat", (route) => {
    const request = route.request()
    if (request.method() === "DELETE") {
      changes.push("remove")
      heartbeat = off
    } else {
      const body = request.postDataJSON()
      changes.push(body)
      heartbeat = { ...off, configured: true, enabled: body.enabled }
      if (body.enabled) heartbeat.lastAttempt = heartbeat.lastSuccess = iso(now - 120_000)
    }
    return json(route, heartbeat)
  })
  await page.route("**/api/v1/system/alerts/heartbeat/test", (route) => {
    changes.push(route.request().postDataJSON())
    heartbeat = { ...heartbeat, lastAttempt: iso(now), error: "The monitor returned HTTP 503." }
    return json(route, heartbeat)
  })

  await page.goto("/metrics/alerts")
  const panel = page.getByRole("region", { name: "Server heartbeat" })
  const actions = panel.getByRole("button", { name: "Heartbeat actions" })
  const setup = panel.getByRole("button", { name: "Set up heartbeat" })
  await setup.click()
  const form = page.getByRole("dialog", { name: "Set up server heartbeat" })
  await expect(form).toContainText("every minute")
  await expect(form).toContainText("Telegram or Slack")
  const input = form.getByLabel("Ping URL")
  await expect(input).toHaveAttribute("type", "password")
  const enable = form.getByRole("button", { name: "Enable heartbeat" })
  await expect(enable).toBeDisabled()
  await input.fill(secret)
  await enable.click()
  await expect(panel).toContainText("Last ping accepted")
  await expect(page.getByLabel("Ping URL")).toHaveCount(0)
  await expect(page.locator("body")).not.toContainText("fake-secret")
  await panel.getByRole("button", { name: "Ping now" }).click()
  await expect(panel).toContainText("Ping failed")
  await expect(panel).toContainText("HTTP 503")
  await expect(panel).toContainText("Last success")
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    ),
  ).toBe(false)

  await actions.click()
  await page.getByRole("menuitem", { name: "Pause" }).click()
  const pause = page.getByRole("dialog", { name: "Pause server heartbeat" })
  await expect(pause).toContainText("monitor may alert")
  await pause.getByRole("button", { name: "Pause heartbeat" }).click()
  await expect(panel).toContainText("Paused")
  await expect(panel.getByRole("button", { name: "Ping now" })).toHaveCount(0)

  await actions.click()
  await page.getByRole("menuitem", { name: "Replace URL" }).click()
  const replace = page.getByRole("dialog", { name: "Replace ping URL" })
  await expect(replace.getByLabel("Ping URL")).toHaveValue("")
  await expect(replace).toContainText("stay paused")
  const next = "https://monitor.example/new"
  await replace.getByLabel("Ping URL").fill(next)
  await replace.getByRole("button", { name: "Replace URL" }).click()
  await expect(replace).toHaveCount(0)
  await panel.getByRole("button", { name: "Resume" }).click()
  await expect(panel).toContainText("Last ping accepted")

  await actions.click()
  await page.getByRole("menuitem", { name: "Remove" }).click()
  const remove = page.getByRole("dialog", { name: "Remove server heartbeat" })
  await expect(remove).toContainText("monitor may alert")
  await remove.getByRole("button", { name: "Remove heartbeat" }).click()
  await expect(setup).toBeVisible()
  expect(changes).toEqual([
    { enabled: true, url: secret },
    {},
    { enabled: false },
    { enabled: false, url: next },
    { enabled: true },
    "remove",
  ])
})

test("a Just Hub session can read the heartbeat but cannot change or test it", async ({ page }) => {
  await mockHost(page)
  await page.route("**/api/v1/account/sessions", (route) =>
    json(route, [{ current: true, authMethod: "hub" }]),
  )
  await page.route("**/api/v1/deploy/notifications", (route) => json(route, []))
  await page.route("**/api/v1/system/alerts", (route) =>
    json(route, {
      ...nothing,
      heartbeat: { configured: true, enabled: true, intervalSeconds: 60, lastSuccess: iso(now) },
    }),
  )
  await page.goto("/metrics/alerts")
  const panel = page.getByRole("region", { name: "Server heartbeat" })
  await expect(panel).toContainText("Sign in directly")
  await expect(panel).toContainText("Last ping accepted")
  await expect(panel.getByRole("button")).toHaveCount(0)
})
