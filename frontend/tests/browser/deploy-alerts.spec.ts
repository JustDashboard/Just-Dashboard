import { expect, test } from "@playwright/test"
import { json, mockProject, user } from "./deploy-fixture"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"

/**
 * Traffic alerts on Automation settings: rules read as sentences with their
 * state, a new one is a form that speaks its own sentence back, and a test
 * delivery says where it went.
 */
test.describe("traffic alerts", () => {
  test("a phone starter keeps its window and lets a paused recipient stay selected", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 740 })
    await mockProject(page, { showcase: true })
    await page.route("**/api/v1/deploy/7/alerts", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ json: { alerts: [], kinds: ["error_rate", "latency", "silence"] } })
        : route.fallback(),
    )
    await page.goto("/deploy/7/settings/automation")
    await page.addStyleTag({ content: "html { font-size: 150% }" })
    await page
      .locator("#alerts")
      .getByRole("button", { name: /^No traffic/ })
      .press("Enter")
    const sheet = page.getByRole("dialog", { name: "Add alert" })
    await expect(sheet.getByRole("radio", { name: /^No traffic/ })).toBeChecked()
    await expect(sheet.getByLabel("Alert limit")).toHaveCount(0)
    await expect(sheet.getByLabel("Alert window in minutes")).toHaveValue("10")
    const tell = sheet.getByRole("group", { name: "Tell", exact: true })
    await expect(tell).toContainText("E-mail · oncall@acme.test · paused")
    await expect(tell).toContainText("None chosen: every enabled channel is told.")
    const paused = tell.getByRole("switch", { name: "On-call mail" })
    await paused.press("Space")
    await expect(paused).toBeChecked()
    await expect(tell).not.toContainText("None chosen")
    const submit = sheet.getByRole("button", { name: "Add alert" })
    await expect(submit).toBeInViewport()
    const sent = page.waitForRequest(
      (request) => request.method() === "POST" && request.url().endsWith("/deploy/7/alerts"),
    )
    await submit.press("Enter")
    expect((await sent).postDataJSON()).toEqual({
      kind: "silence",
      threshold: 0,
      windowMinutes: 10,
      channels: [62],
      enabled: true,
    })
    await expect(sheet).toHaveCount(0)
  })

  test("the phone keeps the reading with its threshold and links to the enabled channels", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockProject(page, { showcase: true })
    await page.goto("/deploy/7/settings/automation")
    const section = page.locator("#alerts")
    const rule = section.getByRole("list", { name: "Alert rules" }).getByRole("listitem")
    await expect(rule.getByText("more than 1% of requests fail over 5 min")).toBeVisible()
    await expect(rule.getByText("Firing · 4.2% failing", { exact: true })).toBeVisible()
    await expect(section).not.toContainText(/Team alerts|Status hook|On-call mail/)
    const channels = section.getByRole("link", { name: "2 notification channels" })
    await expect(channels).toHaveAttribute("href", "/deploy/notifications")
    expect(await rule.evaluate((row) => row.scrollWidth <= row.clientWidth)).toBe(true)
    await channels.click()
    await expect(page).toHaveURL(/\/deploy\/notifications$/)
    const recipients = page.getByRole("list", { name: "Notification channels" })
    await expect(recipients).toContainText("Team alerts")
    await expect(recipients).toContainText("Status hook")
  })

  test("a new rule keeps its threshold and enabled recipients beside Save on a phone", async ({
    page,
  }) => {
    await mockProject(page, { showcase: true })
    await page.setViewportSize({ width: 320, height: 720 })
    await page.goto("/deploy/7/settings/automation")
    await page.locator("#alerts").getByRole("button", { name: "Add alert" }).click()
    const sheet = page.getByRole("dialog", { name: "Add alert" })
    const summary = sheet.locator("[data-overlay-footer]")
    await expect(summary).toContainText("1%")
    await expect(summary).toContainText("2 enabled channels")
    await sheet.getByRole("switch", { name: /Team alerts/ }).click()
    await expect(summary).toContainText("1 enabled channel")
    await expect(summary).toBeInViewport()
    await sheet.getByRole("button", { name: "Cancel" }).click()
  })

  test("a rule with its own recipients opens that selection without counting paused channels", async ({
    page,
  }) => {
    await mockProject(page, { showcase: true })
    await page.goto("/deploy/7/settings/automation")
    await page.evaluate(async () => {
      await fetch("/api/v1/deploy/7/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "silence", windowMinutes: 10, channels: [61, 62] }),
      })
    })
    await page.reload()
    const rules = page.getByRole("list", { name: "Alert rules" })
    const count = rules.getByRole("button", { name: "1 channel", exact: true })
    const recipients = page.getByRole("dialog", { name: "Alert recipients" })
    await count.click()
    await expect(recipients.getByRole("listitem")).toHaveText(["Team alerts"])
    await expect(page.getByRole("dialog", { name: "Edit alert" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(count).toBeFocused()

    await page.setViewportSize({ width: 390, height: 844 })
    await count.click()
    await expectPhoneScreen(recipients, "task", 390, 844)
    await expect(recipients.getByText("Alert recipients", { exact: true })).toHaveCount(1)
    await expect(recipients.getByRole("listitem")).toHaveText(["Team alerts"])
    await expect(page.getByRole("dialog", { name: "Edit alert" })).toHaveCount(0)
    const close = await expectPhoneBack(recipients, "Close")
    await close.click()
    await expect(count).toBeFocused()
  })

  test("rules read as sentences, and a new one is added from a form", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/settings/automation")
    const card = page.getByRole("region", { name: "Traffic alerts" }).or(page.locator("#alerts"))
    await expect(card.getByText("Failing requests")).toBeVisible()
    await expect(card.getByText("more than 1% of requests fail over 5 min")).toBeVisible()
    await expect(card.getByText(/Firing · 4\.2% failing/)).toBeVisible()
    await expect(card.getByText("Nobody is told", { exact: true })).toBeVisible()
    // The last reading is drawn against the rule's line, not only spelled out.
    await expect(card.getByRole("meter", { name: "4.2% failing against a 1% line" })).toBeVisible()
    // Rules exist, so the starter cards for an empty section are not drawn.
    await expect(card.getByRole("button", { name: /^No traffic/ })).toHaveCount(0)

    await card.getByRole("button", { name: "Add alert" }).click()
    await expect(
      page.getByRole("dialog").getByRole("link", { name: "Add a channel" }),
    ).toHaveAttribute("href", "/deploy/notifications")
    // The kind is one choice of three, picked by its card, and the unit sits
    // inside the limit's edge.
    const kinds = page.getByRole("radiogroup", { name: "Alert kind" })
    await expect(kinds.getByRole("radio", { name: /^Failing requests/ })).toHaveAttribute(
      "aria-checked",
      "true",
    )
    // The arrow keys move the pick, as in a native radio group.
    await kinds.getByRole("radio", { name: /^Failing requests/ }).press("ArrowRight")
    await expect(kinds.getByRole("radio", { name: /^Slow responses/ })).toHaveAttribute(
      "aria-checked",
      "true",
    )
    await expect(kinds.getByRole("radio", { name: /^Slow responses/ })).toBeFocused()
    await expect(kinds.getByRole("radio", { name: /^Failing requests/ })).toHaveAttribute(
      "tabindex",
      "-1",
    )
    // A modified arrow is the browser's: Alt+← is Back, and the grid neither
    // takes it from the browser nor picks another kind with it.
    await page.evaluate(() => {
      const seen = window as unknown as { backKept?: boolean }
      window.addEventListener("keydown", (event) => {
        if (event.altKey && event.key === "ArrowLeft") seen.backKept = !event.defaultPrevented
      })
    })
    await kinds.getByRole("radio", { name: /^Slow responses/ }).press("Alt+ArrowLeft")
    await expect(kinds.getByRole("radio", { name: /^Slow responses/ })).toHaveAttribute(
      "aria-checked",
      "true",
    )
    expect(await page.evaluate(() => (window as unknown as { backKept?: boolean }).backKept)).toBe(
      true,
    )
    await expect(page.getByRole("dialog").getByText("ms", { exact: true })).toBeVisible()
    await page.getByLabel("Alert limit").fill("800")
    await page.getByLabel("Alert window in minutes").fill("10")
    // The form speaks the rule back before it is saved.
    await expect(
      page.getByText("Slow responses: more than 1 in 20 requests slower than 800ms over 10 min."),
    ).toBeVisible()
    await page.getByRole("button", { name: "Add alert" }).click()
    await expect(
      card.getByText("more than 1 in 20 requests slower than 800ms over 10 min"),
    ).toBeVisible()
  })

  // The Logs page is where a reader finds out that nobody would have been told,
  // so the first rule is added there, in a sheet over the page, with the same
  // form Automation settings uses.
  test("the logs page adds the first rule from a sheet over its Insights", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/logs?view=insights")
    await expect(page.getByText("1 firing")).toBeVisible()
    // Start from a deployment with no rule at all.
    await page.evaluate(() => fetch("/api/v1/deploy/7/alerts/91", { method: "DELETE" }))
    await page.reload()

    await expect(page.getByText("No alerts", { exact: true })).toBeVisible()
    await page.getByRole("button", { name: "Add alert" }).click()
    // The same title Automation's sheet carries: one form, one name.
    const sheet = page.getByRole("dialog", { name: "Add alert" })
    await expect(sheet).toBeVisible()
    // It opens on what the rule would watch today.
    await expect(sheet.getByText("1.0% failing")).toBeVisible()
    await sheet.getByLabel("Alert limit").fill("2")
    await sheet.getByRole("button", { name: "Add alert" }).click()

    await expect(sheet).toHaveCount(0)
    await expect(page.getByText("All quiet", { exact: true })).toBeVisible()
    // What the rule watches is the word's title: the line under the window
    // has room for the state and who is told, not for the rule's sentence.
    await expect(
      page.getByTitle(/1 of 1 alert watching — more than 2% of requests fail over 5 min/),
    ).toBeVisible()
  })

  test("a viewer can read traffic rules but cannot edit one or start the first", async ({
    page,
  }) => {
    await mockProject(page, { showcase: true })
    await page.route("**/api/v1/auth/session", (route) =>
      json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
    )
    await page.goto("/deploy/7/settings/automation")
    const section = page.locator("#alerts")
    await expect(section.getByText("more than 1% of requests fail over 5 min")).toBeVisible()
    await expect(
      section.getByRole("button", { name: /^(Add alert|Edit |Actions for )/ }),
    ).toHaveCount(0)
    await section.getByText("Failing requests", { exact: true }).click()
    await expect(page.getByRole("dialog", { name: "Edit alert" })).toHaveCount(0)

    await page.route("**/api/v1/deploy/7/alerts", (route) =>
      json(route, { alerts: [], kinds: ["error_rate", "latency", "silence"] }),
    )
    await page.reload()
    await expect(section).toContainText("Nobody is told when this deployment fails")
    await expect(
      section.getByRole("button", {
        name: /^(Add alert|No traffic|Failing requests|Slow responses)/,
      }),
    ).toHaveCount(0)
  })
})
