import { expect, test } from "@playwright/test"
import { ingressOnly, json, mockProxy, user } from "./proxy-fixtures"
import { risen } from "./risen"

test("an administrator can add renewal failure and served certificate alerts", async ({ page }) => {
  await mockProxy(page, { included: true })
  const rules: Array<Record<string, unknown>> = []
  const created: Array<Record<string, unknown>> = []
  await page.route("**/api/v1/proxy/alerts", (route) =>
    json(route, { rules, subjects: [], history: [], intervalSeconds: 300 }),
  )
  await page.route("**/api/v1/deploy/notifications", (route) => json(route, []))
  await page.route("**/api/v1/proxy/alerts/rules", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>
    created.push(body)
    const rule = { id: rules.length + 1, ...body }
    rules.push(rule)
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify(rule),
    })
  })
  // Alerts is a page of its own, reached from the menu at the end of the overview's line.
  await page.goto("/proxy")
  await page
    .locator("[data-slot='host-identity']")
    .getByRole("button", { name: "More nginx actions" })
    .click()
  await page.getByRole("menuitem", { name: "Alerts" }).click()
  await expect(page).toHaveURL(/\/proxy\/alerts$/)
  const sheet = page.getByRole("region", { name: "Rules", exact: true })
  await expect(sheet).toBeVisible()

  for (const [label, kind] of [
    ["Renewal failed", "renewal_failed"],
    ["Served certificate differs", "served_drift"],
  ]) {
    await page.getByRole("button", { name: "Add rule" }).click()
    const form = page.getByRole("dialog", { name: "Add alert" })
    await form.getByRole("radio", { name: new RegExp(label) }).click()
    await form.getByRole("button", { name: "Add alert" }).click()
    await expect(sheet.getByText(label, { exact: true })).toBeVisible()
    expect(created.at(-1)).toMatchObject({ kind, params: {}, channels: [] })
  }

  await page.getByRole("button", { name: "Add rule" }).click()
  const gradeForm = page.getByRole("dialog", { name: "Add alert" })
  await gradeForm.getByRole("radio", { name: /Watched TLS grade below minimum/ }).click()
  await gradeForm
    .getByRole("radiogroup", { name: "Minimum TLS grade" })
    .getByRole("radio", { name: "B" })
    .click()
  await gradeForm.getByRole("button", { name: "Add alert" }).click()
  await expect(sheet.getByText("Watched TLS grade below minimum", { exact: true })).toBeVisible()
  expect(created.at(-1)).toMatchObject({ kind: "watch_grade_below", params: { grade: "B" } })
})

for (const width of [390, 1440]) {
  test(`alerts at ${width} put the firing subject and its mute ahead of coverage`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockProxy(page, { included: true })
    const now = new Date().toISOString()
    await page.route("**/api/v1/proxy/alerts", (route) =>
      json(route, {
        intervalSeconds: 300,
        lastPass: now,
        rules: [
          {
            id: 1,
            kind: "site_errors",
            params: { threshold: 5, minutes: 15, minRequests: 20 },
            channels: [],
            enabled: true,
            createdAt: now,
            updatedAt: now,
          },
        ],
        subjects: [
          {
            ruleId: 1,
            kind: "site_errors",
            subject: "legacy.example.com",
            level: "danger",
            label: "legacy.example.com",
            detail: "12% answered 5xx",
            state: "firing",
            since: now,
            muted: false,
          },
        ],
        history: [],
      }),
    )
    await page.route("**/api/v1/deploy/notifications", (route) =>
      json(route, [
        {
          id: 1,
          name: "#ops",
          kind: "slack",
          url: "",
          target: "hooks.slack.com/services/T0",
          events: [],
          enabled: true,
          createdAt: now,
          updatedAt: now,
        },
      ]),
    )
    await page.goto("/proxy")
    // The overview's line says what fires, and the words lead to it.
    await expect(
      page.locator("[data-slot='host-identity']").getByRole("link", { name: "1 alert firing" }),
    ).toHaveAttribute("href", "/proxy/alerts")

    await page.getByRole("button", { name: "More nginx actions" }).click()
    const incidents = page.getByRole("menuitem", { name: /Alerts/ })
    await expect(incidents).toContainText("1 alert firing")
    await incidents.click()
    await expect(page).toHaveURL(/\/proxy\/alerts$/)
    const firing = page.getByRole("region", { name: "Firing" })
    const mute = firing.getByRole("button", { name: "Mute legacy.example.com" })
    await expect(firing.getByText("legacy.example.com")).toBeVisible()
    await expect(firing.getByText("12% answered 5xx")).toBeVisible()
    await expect(mute).toBeInViewport()
    const coverage = page
      .getByRole("region", { name: "Rules", exact: true })
      .getByRole("button", { name: "Rule coverage" })
    await expect(coverage).toHaveAttribute("aria-expanded", "false")
    await risen(page)
    expect((await mute.boundingBox())!.y).toBeLessThan((await coverage.boundingBox())!.y)
    await coverage.click()
    const watched = page.getByRole("region", { name: "What the rules watch" })
    await expect(watched).toContainText("1 firing")
    // Certificates are marked as Let's Encrypt. What the rules watch was wired to the channels
    // told until 0.9.22 (#721); it is a reading line an area now.
    await expect(watched.locator("img[src='/logos/lets-encrypt.svg']")).toHaveCount(1)
    await expect(page.locator("[data-slot='wire-flow']")).toHaveCount(0)
    // A rule is a card that opens its form.
    await page.getByRole("button", { name: "Edit Site failing" }).click()
    await expect(page.getByRole("dialog", { name: "Edit alert" })).toBeVisible()
  })
}

const noRules = { rules: [], subjects: [], history: [], intervalSeconds: 300 }

for (const width of [1280, 390]) {
  test(`the alerts page opens on what it is, with Add rule as its command, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockProxy(page, { included: true })
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/proxy/alerts", async (route) => {
      await held
      return json(route, noRules)
    })
    await page.route("**/api/v1/deploy/notifications", (route) => json(route, []))
    await page.goto("/proxy/alerts")

    // The line is there while the rules are read, where it will stand.
    const identity = page.locator("[data-slot='host-identity']")
    await expect(identity).toHaveAttribute("data-layout", "project")
    await expect(identity.getByText("Reading the rules…")).toBeVisible()
    await risen(page)
    const loading = await identity.boundingBox()

    release()
    await expect(identity.getByText("No rules on", { exact: true })).toBeVisible()
    await expect(identity.getByText("telling nobody yet", { exact: true })).toBeVisible()
    await expect(page.getByText("Checks start when you add a rule.")).toBeVisible()
    await risen(page)
    const loaded = await identity.boundingBox()
    expect(loaded?.y).toBe(loading?.y)
    expect(loaded?.height).toBe(loading?.height)

    // No way back above it and no row of figures: the rail names the section.
    await expect(page.locator("[data-slot='page-context']")).toHaveCount(0)
    await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)
    // Add rule is the line's one command, and nowhere else on the page.
    const add = page.getByRole("button", { name: "Add rule" })
    await expect(add).toHaveCount(1)
    await expect(identity.getByRole("button", { name: "Add rule" })).toHaveAttribute(
      "data-variant",
      "default",
    )
    // The line says how often the rules are checked, which a paragraph
    // under Rules used to.
    await expect(identity.getByText("checks every 5 min")).toBeVisible()
    await expect(page.getByText(/Nobody is told when a certificate runs low/)).toHaveCount(0)

    // All ten kinds stay in Add rule, including their thresholds and help.
    const rules = page.getByRole("region", { name: "Rules", exact: true })
    await expect(rules.locator("[data-slot=choice-card]")).toHaveCount(0)
    await add.click()
    const form = page.getByRole("dialog", { name: "Add alert" })
    const options = form.getByRole("radio")
    await expect(options).toHaveCount(10)
    await expect(options.filter({ hasText: "Certificate expiring" })).toContainText(
      "21, 7, 3 and 1 days left",
    )
    await expect(form.getByTitle("Told once at each threshold a certificate crosses.")).toHaveCount(
      1,
    )
    await options.filter({ hasText: "Upstream down" }).click()
    await expect(form.getByLabel("Down for")).toHaveValue("5")
    // The field's help is behind its label, not under it.
    await expect(form.getByText("From 5 minutes to a day; checked every 5 minutes.")).toHaveCount(0)
    await form.getByRole("button", { name: "What this setting does" }).focus()
    await expect(page.getByRole("tooltip")).toContainText("From 5 minutes to a day")

    const overflow = await page
      .locator("[data-slot='page']")
      .evaluate((element) => element.scrollWidth > element.clientWidth + 1)
    expect(overflow).toBe(false)
  })
}

test("a paused rule is distinct from an empty alert list or a successful check", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  const at = new Date().toISOString()
  await page.route("**/api/v1/proxy/alerts", (route) =>
    json(route, {
      ...noRules,
      rules: [
        {
          id: 1,
          kind: "renewal_failed",
          params: {},
          channels: [],
          enabled: false,
          createdAt: at,
          updatedAt: at,
        },
      ],
    }),
  )
  await page.route("**/api/v1/deploy/notifications", (route) => json(route, []))
  await page.goto("/proxy/alerts")
  await expect(page.getByRole("region", { name: "Firing" })).toContainText("All rules are paused.")
  await expect(page.getByRole("region", { name: "Rules", exact: true })).toContainText("1 paused")
  await expect(page.getByText("Checks start when you add a rule.")).toHaveCount(0)
})

test("on a narrow phone editing returns to the rule with coverage and the saved values intact", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 760 })
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/alerts", (route) =>
    json(route, {
      ...noRules,
      rules: [
        { id: 7, kind: "upstream_down", params: { minutes: 15 }, channels: [17], enabled: true },
      ],
    }),
  )
  await page.route("**/api/v1/deploy/notifications", (route) => json(route, []))
  await page.goto("/proxy/alerts")
  await page.addStyleTag({ content: "html { font-size: 150% }" })
  const coverage = page.getByRole("button", { name: "Rule coverage" })
  await coverage.press("Enter")
  const edit = page.getByRole("button", { name: "Edit Upstream down", exact: true })
  await edit.press("Enter")
  const sheet = page.getByRole("dialog", { name: "Edit alert" })
  await expect(sheet).toContainText("Some selected channels aren’t listed")
  await expect(sheet).not.toContainText("every channel you add later")
  const unavailable = sheet.getByRole("switch", { name: "Unavailable channel #17" })
  await unavailable.press("Space")
  await expect(sheet).toContainText("every channel you add later")
  await unavailable.press("Space")
  await expect(unavailable).toBeChecked()
  await expect(sheet).not.toContainText("every channel you add later")
  const name = sheet.getByText("Watched TLS grade below minimum", { exact: true })
  await expect(name).toBeVisible()
  expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  const minutes = sheet.getByLabel("Down for")
  await expect(minutes).toHaveValue("15")
  await minutes.fill("60")
  await expect(sheet.getByRole("button", { name: "Save alert" })).toBeInViewport()
  await minutes.press("Escape")
  await expect(sheet).toHaveCount(0)
  await expect(edit).toBeFocused()
  await expect(coverage).toHaveAttribute("aria-expanded", "true")
  await edit.press("Enter")
  await expect(minutes).toHaveValue("15")
  await sheet.getByRole("button", { name: "Cancel" }).press("Enter")
  await expect(edit).toBeFocused()
})

test("the line counts the rules that are on, what fires and who is told", async ({ page }) => {
  await mockProxy(page, { included: true })
  const now = new Date().toISOString()
  const rule = (id: number, kind: string, enabled: boolean) => ({
    id,
    kind,
    params: {},
    channels: [],
    enabled,
    createdAt: now,
    updatedAt: now,
  })
  await page.route("**/api/v1/proxy/alerts", (route) =>
    json(route, {
      intervalSeconds: 300,
      lastPass: now,
      rules: [
        rule(1, "cert_expired", true),
        rule(2, "engine_down", true),
        rule(3, "renewal_failed", false),
      ],
      subjects: [
        {
          ruleId: 1,
          kind: "cert_expired",
          subject: "old.example.com",
          level: "danger",
          label: "old.example.com",
          detail: "expired yesterday",
          state: "firing",
          since: now,
          muted: false,
        },
      ],
      history: [],
    }),
  )
  await page.route("**/api/v1/deploy/notifications", (route) =>
    json(route, [
      {
        id: 1,
        name: "#ops",
        kind: "slack",
        url: "",
        target: "hooks.slack.com/services/T0",
        events: [],
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
    ]),
  )
  await page.goto("/proxy/alerts")
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("2 rules on", { exact: true })).toBeVisible()
  await expect(identity.getByText("1 firing", { exact: true })).toBeVisible()
  await expect(identity.getByText("telling 1 channel", { exact: true })).toBeVisible()
  // How many are paused is the list's count, not the line's.
  await expect(identity.getByText("1 paused", { exact: true })).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Rules", exact: true })).toContainText(
    "3 rules · 1 paused",
  )
  // Check now is Firing's own verb, and still asks.
  let asked = 0
  await page.route("**/api/v1/proxy/alerts/evaluate", (route) => {
    asked += 1
    return json(route, {})
  })
  await page
    .getByRole("region", { name: "Firing" })
    .getByRole("button", { name: "Check now" })
    .click()
  await expect.poll(() => asked).toBe(1)
})

test("an account that only reads is told the rules are an administrator's, and the server is not asked", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  const asked: string[] = []
  for (const path of ["proxy/alerts", "deploy/notifications"]) {
    await page.route(`**/api/v1/${path}`, (route) => {
      asked.push(path)
      return route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "forbidden", message: "Not allowed" } }),
      })
    })
  }
  await page.goto("/proxy/alerts")
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("Administrators only")).toBeVisible()
  await expect(page.getByText("Only an administrator reads and sets the alert rules")).toBeVisible()
  // It read the server's refusal as a failure to retry.
  await expect(page.getByText("Not allowed")).toHaveCount(0)
  await expect(page.getByRole("button", { name: /Add rule|Check now|Try again/ })).toHaveCount(0)
  expect(asked).toEqual([])
})

test("behind the Caddy ingress a rule that reads nothing here is not counted as watching", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/status", (route) => json(route, ingressOnly))
  const now = new Date().toISOString()
  const rule = (id: number, kind: string) => ({
    id,
    kind,
    params: {},
    channels: [],
    enabled: true,
    createdAt: now,
    updatedAt: now,
  })
  await page.route("**/api/v1/proxy/alerts", (route) =>
    json(route, {
      intervalSeconds: 300,
      lastPass: now,
      rules: [rule(1, "engine_down"), rule(2, "watch_unreachable")],
      subjects: [],
      history: [],
      // As the server answers with no nginx, no systemd unit, no certbot and no certificate file.
      absent: [
        "cert_expiring",
        "cert_expired",
        "renewal_failed",
        "served_drift",
        "engine_down",
        "upstream_down",
        "site_errors",
      ],
    }),
  )
  await page.route("**/api/v1/deploy/notifications", (route) => json(route, []))
  await page.goto("/proxy/alerts")

  // One rule judges something; the engine's is on and can never fire.
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("1 rule on", { exact: true })).toBeVisible()
  await expect(identity.getByText("1 not on this server", { exact: true })).toBeVisible()
  await expect(page.getByRole("region", { name: "Firing" })).toContainText("1 rule checked")

  const rules = page.getByRole("list", { name: "Alert rules" })
  const engine = rules.getByRole("listitem").filter({ hasText: "Engine not running" })
  await expect(engine).toContainText("Not on this server")
  await expect(engine).not.toContainText("Watching")
  const watched = rules.getByRole("listitem").filter({ hasText: "Watched endpoint unreachable" })
  await expect(watched).toContainText("Watching")
  // A row is one height whichever it says.
  const heights = await rules
    .getByRole("listitem")
    .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)))
  expect(new Set(heights).size).toBe(1)

  // The area's line says the same, and offers no rule for it.
  await page.getByRole("button", { name: "Rule coverage" }).click()
  const area = page.getByRole("region", { name: "What the rules watch" })
  await expect(area).toContainText("not on this server")
  await expect(page.getByRole("button", { name: "Watch the engine" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Watch sites" })).toHaveCount(0)

  // The form names them and lets none be chosen; it opens on a kind that judges.
  await page.getByRole("button", { name: "Add rule" }).click()
  const form = page.getByRole("dialog", { name: "Add alert" })
  await expect(form.getByRole("radio", { name: /Site failing/ })).toBeDisabled()
  await expect(form.getByRole("radio", { name: /Site failing/ })).toContainText(
    "not on this server",
  )
  await expect(form.getByRole("radio", { name: /Watched endpoint unreachable/ })).toBeEnabled()
  await expect(form.getByRole("radio", { name: /Watched endpoint unreachable/ })).toHaveAttribute(
    "aria-checked",
    "true",
  )
})
