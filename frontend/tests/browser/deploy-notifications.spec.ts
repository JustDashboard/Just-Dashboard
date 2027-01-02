import { expect, test, type Page } from "@playwright/test"
import { json, mockProject, now } from "./deploy-fixture"
import { checkCredentialResult } from "./credential-result"
import { navigationButton } from "./navigation-button"

/**
 * Notification channel editing. The shared fixture only wires up creation,
 * enable/pause, test-delivery and delete; the plain "edit and save" route
 * (`PUT /deploy/notifications/{id}`) is answered here per test, and each
 * test seeds its own channel by overriding the list read — the fixture's own
 * `notificationChannels` starts empty and there is no option to preload it.
 */

test("editing an e-mail channel waits for its host, sender and recipients, then sends them", async ({
  page,
}) => {
  await mockProject(page)
  const channel = {
    id: 90,
    name: "Ops email",
    kind: "email",
    url: "",
    target: "ops@example.test",
    events: ["run.succeeded", "run.failed"],
    enabled: true,
    createdAt: now,
    updatedAt: now,
  }
  await page.route("**/api/v1/deploy/notifications", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await json(route, [channel])
  })
  const writes: Record<string, unknown>[] = []
  await page.route("**/api/v1/deploy/notifications/90", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    writes.push(route.request().postDataJSON() as Record<string, unknown>)
    await json(route, { ...channel, name: "Ops email renamed" })
  })

  await page.goto("/deploy/notifications")
  await expect(page.getByText("Ops email", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Actions for Ops email" }).click()
  await page.getByRole("menuitem", { name: "Edit channel" }).click()

  // The list read has no `config` at all, and the server keeps only the
  // password when it is blank — the host, the sender and the recipients are
  // required on every write, so the form says so and the button waits.
  await expect(page.getByText("Enter the delivery settings again")).toBeVisible()
  await page.getByLabel("Name", { exact: true }).fill("Ops email renamed")
  const save = page.getByRole("button", { name: "Save channel" })
  await expect(save).toBeDisabled()
  await page.locator("#notification-smtp-host").fill("smtp.example.test")
  await page.locator("#notification-from").fill("Deploys <deploys@example.test>")
  await expect(save).toBeDisabled()
  await page.locator("#notification-to").fill("ops@example.test")
  await expect(save).toBeEnabled()
  await save.click()
  await expect(page.getByText("Notification channel saved")).toBeVisible()

  const body = writes.at(-1) as { config: Record<string, unknown> }
  expect(body.config.smtpHost).toBe("smtp.example.test")
  expect(body.config.from).toBe("Deploys <deploys@example.test>")
  expect(body.config.to).toEqual(["ops@example.test"])
  // A blank password keeps the stored one, so none is sent.
  expect(body.config.smtpPassword).toBeUndefined()
})

test("editing a Discord channel keeps its webhook hidden until Replace delivery settings is opened", async ({
  page,
}) => {
  await mockProject(page)
  const channel = {
    id: 91,
    name: "Release pings",
    kind: "discord",
    url: "https://discord.com/api/webhooks/123456/••••",
    target: "https://discord.com/api/webhooks/123456/••••",
    events: [],
    enabled: true,
    createdAt: now,
    updatedAt: now,
  }
  await page.route("**/api/v1/deploy/notifications", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await json(route, [channel])
  })

  await page.goto("/deploy/notifications")
  await page.getByRole("button", { name: "Actions for Release pings" }).click()
  await page.getByRole("menuitem", { name: "Edit channel" }).click()

  // Blank is safe here (the update route keeps the stored URL when the field
  // is omitted), so the stored address is shown as a reading, masked, and
  // nothing takes input until it is replaced.
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByText("https://discord.com/api/webhooks/123456/••••")).toBeVisible()
  await expect(page.getByLabel("Discord webhook URL")).toHaveCount(0)
  await page.getByRole("button", { name: "Replace delivery settings" }).click()
  await expect(page.getByLabel("Discord webhook URL")).toBeVisible()
  // A Slack address in the Discord field is named for what it is.
  await page.getByLabel("Discord webhook URL").fill("https://hooks.slack.com/services/T0/B0/x")
  await expect(dialog.getByText(/That is a Slack address/)).toBeVisible()
  await page.getByLabel("Discord webhook URL").fill("https://discord.com/api/webhooks/1/abc")
  await expect(dialog.getByText("Discord webhook", { exact: true })).toBeVisible()
})

/**
 * The cards, the recent messages and the channel's sheet all answer one
 * question — are the messages arriving — from the list's own last delivery
 * and strip and from each channel's log.
 */
test("each channel says how its last message went, and its sheet reads every attempt", async ({
  page,
}) => {
  await mockProject(page)
  // Keep ordering and exact relative-time readings independent of worker scheduling.
  const fixtureTime = Date.now()
  await page.clock.setFixedTime(fixtureTime)
  const at = (hours: number) => new Date(fixtureTime - hours * 3_600_000).toISOString()
  const failing = {
    id: 92,
    name: "Status hook",
    kind: "webhook",
    url: "https://n8n.acme.test/webhook/deploys",
    target: "https://n8n.acme.test/webhook/deploys",
    events: ["run.started", "run.failed"],
    enabled: true,
    createdAt: now,
    updatedAt: now,
    lastDelivery: {
      status: "failed",
      event: "run.failed",
      responseClass: "5xx",
      createdAt: at(2),
    },
    recent: [
      { status: "delivered", createdAt: at(5), test: false },
      { status: "failed", createdAt: at(2), test: false },
    ],
  }
  const paused = {
    id: 93,
    name: "Release pings",
    kind: "slack",
    url: "https://hooks.slack.com/services/T0/B0/••••",
    target: "https://hooks.slack.com/services/T0/B0/••••",
    events: ["run.succeeded"],
    enabled: false,
    createdAt: now,
    updatedAt: now,
  }
  await page.route("**/api/v1/deploy/notifications", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await json(route, [paused, failing])
  })
  await page.route("**/api/v1/deploy/notifications/*/deliveries**", async (route) => {
    const id = Number(new URL(route.request().url()).pathname.split("/").at(-2))
    const delivery = (extra: Record<string, unknown>) => ({
      channelId: id,
      attempt: 1,
      responseClass: "2xx",
      createdAt: at(1),
      ...extra,
    })
    await json(
      route,
      id === 92
        ? [
            delivery({
              id: 5,
              event: "run.started",
              runId: 41,
              status: "pending",
              responseClass: "",
            }),
            delivery({
              id: 4,
              event: "run.failed",
              runId: 40,
              status: "failed",
              attempt: 2,
              responseClass: "5xx",
              createdAt: at(2),
            }),
            delivery({
              id: 3,
              event: "run.succeeded",
              runId: 39,
              status: "failed",
              responseClass: "network",
              nextAttemptAt: new Date(fixtureTime + 10 * 60_000).toISOString(),
            }),
            delivery({ id: 2, event: "test", status: "delivered", createdAt: at(5) }),
          ]
        : [],
    )
  })

  await page.goto("/deploy/notifications")
  // The page has no tiles: its figures stand where the things they count are.
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  const channels = page.locator("[data-slot=panel]").filter({
    has: page.getByRole("heading", { name: "Channels", exact: true }),
  })
  await expect(channels.locator("[data-slot=panel-header]")).toContainText("2 channels · 1 paused")

  // The messages, newest first, each one row whatever number of attempts it
  // took, under what the last day came to: one delivered, one given up on,
  // one still being retried.
  const recent = page.locator("[data-slot=panel]").filter({
    has: page.getByRole("heading", { name: "Recent messages", exact: true }),
  })
  const counts = recent.locator("[data-slot=panel-header]")
  await expect(counts).toContainText("1 delivered · 1 failed · 1 retrying · last 24h")
  await expect(counts.locator(".text-destructive")).toHaveText("1")
  const messages = page.getByRole("list", { name: "Recent messages" }).getByRole("listitem")
  await expect(messages).toHaveCount(4)
  await expect(messages.nth(0)).toContainText("Run started · run 41")
  await expect(messages.nth(0)).toContainText("Sending")
  await expect(messages.nth(1)).toContainText("Release live · run 39")
  await expect(messages.nth(1)).toContainText(/Retrying in/)
  await expect(messages.nth(2)).toContainText("Run failed · run 40")
  await expect(messages.nth(2)).toContainText("Status hook · 2h ago · attempt 2 · server error")
  await expect(messages.nth(2).getByText("Failed", { exact: true })).toBeVisible()
  await expect(messages.nth(3)).toContainText("Test message")
  await expect(messages.nth(3)).toContainText("Status hook · 5h ago")
  await expect(messages.nth(3)).toContainText("Delivered")
  await expect(messages.nth(3)).not.toContainText("accepted")

  // The page opens on the cards: no picture over them.
  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)

  const cards = page.getByRole("list", { name: "Notification channels" }).getByRole("listitem")
  await expect(cards).toHaveCount(2)
  // The channel that gave up on its last message comes first.
  await expect(cards.first()).toContainText("Status hook")
  const hook = cards.filter({ hasText: "Status hook" })
  await expect(hook.getByText(/^Failed 2h/)).toBeVisible()
  await expect(hook.getByRole("img", { name: "Last 2 deliveries: 1 failed" })).toBeVisible()
  await expect(hook).toContainText("Started, Failed")
  // One line: the verbs stand on the card's middle, where a second line under
  // the name had left them level with the name over an empty corner.
  const card = (await hook.boundingBox())!
  const verb = (await hook.getByRole("button", { name: "Send test", exact: true }).boundingBox())!
  expect(Math.abs(card.y + card.height / 2 - (verb.y + verb.height / 2))).toBeLessThanOrEqual(1)
  // A paused channel refuses every delivery, so the test is not offered.
  const pings = cards.filter({ hasText: "Release pings" })
  await expect(pings.getByText("Paused", { exact: true })).toBeVisible()
  await expect(pings.getByRole("button", { name: "Send test", exact: true })).toBeDisabled()

  await page.getByRole("button", { name: "Open Status hook" }).click()
  const sheet = page.getByRole("dialog", { name: "Status hook · history" })
  await expect(sheet.getByRole("heading", { name: "Status hook · history" })).toBeFocused()
  // One given up on; the one with a retry ahead is counted as retrying.
  await expect(sheet.getByText("1 failed", { exact: false })).toBeVisible()
  await expect(sheet.getByText("1 retrying", { exact: false })).toBeVisible()
  // A pending attempt is sending, not failed; one with a retry scheduled says so.
  await expect(sheet.getByText("Sending", { exact: true })).toBeVisible()
  await expect(sheet.getByText(/^Retrying in/)).toBeVisible()
  await expect(sheet.getByText("Failed", { exact: true })).toHaveCount(1)
  await expect(sheet.getByText("Delivered", { exact: true })).toHaveCount(1)
  await expect(sheet.getByText(/accepted/)).toHaveCount(0)
  await expect(sheet.getByText(/Run failed · run 40/)).toBeVisible()
  await expect(sheet.getByText(/attempt 2 · server error/)).toBeVisible()
  await expect(sheet.getByText("Test message", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(messages.nth(2)).toContainText("Run failed · run 40")
  await expect(messages.nth(2)).toContainText("Status hook · 2h ago · attempt 2 · server error")
  await expect(messages.nth(3)).toContainText("Delivered")
  await expect(messages.nth(3)).not.toContainText("accepted")
})

/**
 * The push services ask for a server and a secret rather than one webhook
 * URL, and each field is read against the server's own rule before the press.
 */
test("an ntfy channel takes a generated topic and will not send a token over plain http", async ({
  page,
}) => {
  await mockProject(page)
  const writes: Record<string, unknown>[] = []
  await page.route("**/api/v1/deploy/notifications", async (route) => {
    if (route.request().method() === "GET") return json(route, [])
    if (route.request().method() !== "POST") return route.fallback()
    const input = route.request().postDataJSON() as Record<string, unknown>
    writes.push(input)
    await json(route, {
      channel: { id: 95, ...input, config: undefined, url: "", target: "https://ntfy.lan/••••" },
      secret: "",
    })
  })

  await page.goto("/deploy/notifications")
  await page.getByRole("button", { name: "Add channel", exact: true }).click()
  const kinds = page.getByRole("radiogroup", { name: "Deliver to" }).getByRole("radio")
  await expect(kinds).toHaveCount(10)
  await page
    .getByRole("radiogroup", { name: "Deliver to" })
    .getByRole("radio", { name: /^ntfy/ })
    .click()

  const dialog = page.getByRole("dialog")
  // The public server is written out, so it is seen to be the public one, and
  // the topic says what it guards there.
  await expect(page.locator("#notification-server")).toHaveValue("https://ntfy.sh")
  await expect(dialog.getByText(/anyone who knows the topic reads every message/)).toBeVisible()
  const save = dialog.getByRole("button", { name: "Add channel", exact: true })
  await expect(save).toBeDisabled()
  await page.getByRole("button", { name: "Generate a topic" }).click()
  await expect(page.locator("#notification-topic")).toHaveValue(/^jd-[a-z0-9]{20}$/)
  await expect(save).toBeEnabled()

  await page.locator("#notification-server").fill("http://ntfy.lan")
  await page.locator("#notification-token").fill(`tk_${"a".repeat(29)}`)
  await expect(
    dialog.getByText("A token is not sent over plain http", { exact: false }),
  ).toBeVisible()
  await expect(save).toBeDisabled()
  await page.locator("#notification-server").fill("https://ntfy.lan")
  await expect(save).toBeEnabled()
  await save.click()
  await expect(page.getByText("Notification channel created")).toBeVisible()

  const body = writes.at(-1) as { kind: string; config: Record<string, unknown> }
  expect(body.kind).toBe("ntfy")
  expect(body.config.serverUrl).toBe("https://ntfy.lan")
  expect(body.config.topic).toMatch(/^jd-[a-z0-9]{20}$/)
  expect(body.config.token).toBe(`tk_${"a".repeat(29)}`)
  expect(body.config.webhookUrl).toBeUndefined()
})

test("a Teams channel names a retired connector, and a Pushover edit keeps its keys until replaced", async ({
  page,
}) => {
  await mockProject(page)
  const channel = {
    id: 96,
    name: "Phone",
    kind: "pushover",
    url: "",
    target: "Pushover user uQi••••",
    events: [],
    enabled: true,
    createdAt: now,
    updatedAt: now,
  }
  await page.route("**/api/v1/deploy/notifications", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await json(route, [channel])
  })
  const writes: Record<string, unknown>[] = []
  await page.route("**/api/v1/deploy/notifications/96", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    writes.push(route.request().postDataJSON() as Record<string, unknown>)
    await json(route, channel)
  })

  await page.goto("/deploy/notifications")
  await page.getByRole("button", { name: "Add channel", exact: true }).click()
  await page
    .getByRole("radiogroup", { name: "Deliver to" })
    .getByRole("radio", { name: /^Microsoft Teams/ })
    .click()
  const dialog = page.getByRole("dialog")
  const webhook = page.getByLabel("Teams Workflows webhook URL")
  await webhook.fill("https://contoso.webhook.office.com/webhookb2/abc/IncomingWebhook/def/ghi")
  await expect(dialog.getByText(/stopped delivering to in May 2026/)).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Add channel", exact: true })).toBeDisabled()
  await webhook.fill(
    "https://prod-12.westus.logic.azure.com:443/workflows/8a1f/triggers/manual/paths/invoke?api-version=2016-06-01&sig=abc",
  )
  await expect(dialog.getByText("Microsoft Teams webhook", { exact: true })).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Add channel", exact: true })).toBeEnabled()
  await dialog.getByRole("button", { name: "Cancel" }).click()

  await page.getByRole("button", { name: "Actions for Phone" }).click()
  await page.getByRole("menuitem", { name: "Edit channel" }).click()
  // Both keys are kept when blank, so the stored reading stands in for them
  // and nothing takes input until it is replaced.
  await expect(dialog.getByText("Pushover user uQi••••")).toBeVisible()
  await expect(page.getByLabel("User or group key")).toHaveCount(0)
  await page.getByRole("button", { name: "Replace delivery settings" }).click()
  await expect(page.getByLabel("User or group key")).toBeVisible()
  await expect(dialog.getByText(/sounds through quiet hours/)).toBeVisible()
  await page.getByLabel("Name", { exact: true }).fill("Phone renamed")
  await dialog.getByRole("button", { name: "Save channel" }).click()
  await expect(page.getByText("Notification channel saved")).toBeVisible()
  const body = writes.at(-1) as { name: string; config: Record<string, unknown> }
  expect(body.name).toBe("Phone renamed")
  expect(body.config.token).toBeUndefined()
  expect(body.config.userKey).toBeUndefined()
})

async function createSignedChannel(page: Page) {
  const launch = page.getByRole("button", { name: "Add channel", exact: true })
  await launch.click()
  const sheet = page.getByRole("dialog")
  await sheet.getByRole("radio", { name: /^Signed webhook/ }).click()
  await sheet.getByLabel("Name", { exact: true }).fill("Release monitor")
  await sheet.getByLabel("Endpoint URL").fill("https://receiver.example.test/releases")
  await sheet.getByRole("button", { name: "Add channel", exact: true }).click()
  await expect(sheet).toHaveAccessibleName("Release monitor is ready")
  await expect(sheet.getByText("one-time-notification-secret", { exact: true })).toBeVisible()
  return { launch, sheet }
}

test("a signed channel keeps its only secret through failed copy, Escape and a backdrop press", async ({
  page,
}) => {
  await mockProject(page)
  await page.goto("/deploy/notifications")
  const { launch, sheet } = await createSignedChannel(page)
  await checkCredentialResult(sheet, "signing secret", "one-time-notification-secret")
  await expect(sheet.getByRole("button", { name: "Copy verify command" })).toBeVisible()
  await sheet.getByRole("button", { name: "Done", exact: true }).click()
  await expect(sheet).toHaveCount(0)
  await expect(page.getByText("one-time-notification-secret")).toHaveCount(0)
  await expect(launch).toBeFocused()
})

test.describe("a signed channel on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 680 } })

  test("Back asks before discarding a new signing secret", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy")
    await navigationButton(page).tap()
    await page.getByRole("link", { name: "Notifications", exact: true }).tap()
    await expect(page).toHaveURL(/\/deploy\/notifications$/)
    const { sheet } = await createSignedChannel(page)
    await page.evaluate(() => history.back())
    const keep = sheet.getByRole("button", { name: "Go back" })
    await expect(keep).toBeFocused()
    await expect(sheet.getByText("one-time-notification-secret")).toBeVisible()
    await page.setViewportSize({ width: 680, height: 320 })
    await keep.tap()
    await expect(sheet.getByRole("button", { name: "Copy signing secret" })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(sheet.getByRole("alert")).toContainText("The signing secret is not shown again.")
    await sheet
      .locator("[data-overlay-footer]")
      .getByRole("button", { name: "Close", exact: true })
      .tap()
    await expect(sheet).toHaveCount(0)
    await expect(page).toHaveURL(/\/deploy\/notifications$/)
  })
})

for (const width of [390, 1440]) {
  test.describe(`Teams workflow URL at ${width}px`, () => {
    const touch = width === 390
    test.use({ hasTouch: touch, viewport: { width, height: touch ? 844 : 900 } })

    test("only the webhook field reads sig and validation never contacts the receiver", async ({
      page,
    }) => {
      await mockProject(page)
      const attempts: string[] = []
      await page.route("**/api/v1/deploy/notifications**", async (route) => {
        const request = route.request()
        if (request.method() === "GET") return route.fallback()
        attempts.push(request.method() + " " + new URL(request.url()).pathname)
        return route.abort()
      })
      // These hostnames are form text only. Block any attempted delivery before it leaves Chromium.
      await page.route(/^https?:\/\/fixture\./, async (route) => {
        attempts.push(new URL(route.request().url()).hostname)
        return route.abort()
      })
      const address = "/deploy/notifications?sig=route-only"
      await page.goto(address)
      const open = page.getByRole("button", { name: "Add channel", exact: true })
      await expect(open).toBeVisible()
      await expect(page.getByRole("dialog")).toHaveCount(0)
      if (touch) await open.tap()
      else await open.click()
      const dialog = page.getByRole("dialog", { name: "Add channel" })
      const teams = dialog.getByRole("radiogroup", { name: "Deliver to" }).getByRole("radio", {
        name: /^Microsoft Teams/,
      })
      if (touch) await teams.tap()
      else await teams.click()
      const field = dialog.getByLabel("Teams Workflows webhook URL")
      const submit = dialog.getByRole("button", { name: "Add channel", exact: true })
      const recognized = dialog.getByText("Microsoft Teams webhook", { exact: true })
      await expect(field).toHaveValue("")
      await expect(submit).toBeDisabled()

      const base = "https://fixture.logic.azure.com/workflows/example/triggers/manual/paths/invoke"
      for (const invalid of [
        base + "?api-version=2016-06-01",
        base + "?sig=",
        base + "#sig=present",
        base.replace("/workflows/", "/other/") + "?sig=present",
        base.replace("logic.azure.com", "example.test") + "?sig=present",
      ]) {
        await field.fill(invalid)
        await expect(dialog.getByText("Enter a valid Microsoft Teams webhook URL.")).toBeVisible()
        await expect(recognized).toHaveCount(0)
        await expect(submit).toBeDisabled()
      }
      for (const host of ["logic.azure.com", "powerplatform.com"]) {
        await field.fill(
          base.replace("logic.azure.com", host) + "?api-version=2016-06-01&sig=present",
        )
        await expect(recognized).toBeVisible()
        await expect(submit).toBeEnabled()
        await expect(page).toHaveURL(address)
      }
      await field.fill(base + "?sig=")
      await expect(recognized).toHaveCount(0)
      await expect(submit).toBeDisabled()
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
      await expect(dialog).toBeHidden()
      await expect(page).toHaveURL(address)
      expect(attempts).toEqual([])
    })
  })
}
