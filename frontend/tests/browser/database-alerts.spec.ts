import { expect, test, type Page } from "@playwright/test"
import { mockDatabases, type DatabaseMock } from "./database-fixture"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import { risen } from "./risen"

/**
 * A database's Alerts page: each rule is a card of one height with where it
 * stands, a new one is a form that speaks its own sentence back, a test says
 * where it went, and what was told lately is listed under them. Only an
 * administrator is offered anything to change.
 */

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const HOUR = 3_600_000

/** A moment as the server writes one into a sentence: "2026-10-17 03:00 UTC". */
const utc = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`

/** The newest 03:00 UTC that has passed: when the nightly backup last ran. */
function lastNight() {
  const at = new Date()
  at.setUTCHours(3, 0, 0, 0)
  if (at.getTime() > Date.now()) at.setUTCDate(at.getUTCDate() - 1)
  return at.getTime()
}

const CHANNELS = [
  {
    id: 4,
    name: "on-call",
    kind: "discord",
    url: "https://discord.com/api/webhooks/1290/••••",
    target: "https://discord.com/api/webhooks/1290/••••",
    events: [],
    enabled: true,
    createdAt: ago(9000),
    updatedAt: ago(9000),
  },
  {
    id: 5,
    name: "ops mail",
    kind: "email",
    url: "",
    target: "ops@example.com",
    via: "smtp.example.com",
    events: [],
    enabled: true,
    createdAt: ago(9000),
    updatedAt: ago(9000),
  },
]

type Rule = Record<string, unknown> & { id: number }

const rule = (id: number, over: Record<string, unknown>): Rule => ({
  id,
  connectionId: 1,
  threshold: 0,
  minutes: 0,
  cooldownMinutes: 30,
  notifyRecovery: true,
  channels: [],
  enabled: true,
  createdAt: ago(6000),
  updatedAt: ago(6000),
  ...over,
})

function watching() {
  const ran = lastNight()
  const failed = ran - 48 * HOUR
  return {
    rules: [
      rule(11, { kind: "disk", threshold: 90, minutes: 5 }),
      rule(12, { kind: "connections", threshold: 80, minutes: 5 }),
      rule(13, { kind: "down", minutes: 2 }),
      rule(14, { kind: "backup_missed", connectionId: null, minutes: 60 }),
    ],
    subjects: [
      {
        ruleId: 11,
        subject: "connection:1",
        connectionId: 1,
        label: "shop",
        state: "firing",
        reading: 92.4,
        detail: "92% of the volume shop-pgdata is used (184.8 GB of 200.0 GB); the line is 90%.",
        since: ago(9),
        firedAt: ago(4),
        notifiedAt: ago(4),
        checkedAt: ago(0.2),
      },
      {
        ruleId: 12,
        subject: "connection:1",
        connectionId: 1,
        label: "shop",
        state: "quiet",
        reading: 32,
        detail: "31 of 97 connections in use (32%, 3 more kept for superusers); the line is 80%.",
        checkedAt: ago(0.2),
      },
      {
        ruleId: 13,
        subject: "connection:1",
        connectionId: 1,
        label: "shop",
        state: "quiet",
        reading: 0,
        detail: "shop answers.",
        checkedAt: ago(0.2),
      },
      {
        ruleId: 14,
        subject: "job:3",
        jobId: 3,
        label: "nightly-db",
        state: "quiet",
        reading: (Date.now() - ran) / HOUR,
        detail: `The next run of nightly-db is due ${utc(ran + 24 * HOUR)}.`,
        checkedAt: ago(0.2),
      },
    ],
    events: [
      {
        id: 31,
        ruleId: 11,
        connectionId: 1,
        kind: "disk",
        subject: "connection:1",
        label: "shop",
        event: "fired",
        detail: "92% of the volume shop-pgdata is used (184.8 GB of 200.0 GB); the line is 90%.",
        delivered: 2,
        failed: 0,
        createdAt: ago(4),
      },
      {
        id: 30,
        ruleId: 13,
        connectionId: 1,
        kind: "down",
        subject: "connection:1",
        label: "shop",
        event: "recovered",
        detail: "shop answers.",
        delivered: 2,
        failed: 0,
        createdAt: ago(1300),
      },
      {
        id: 29,
        ruleId: 13,
        connectionId: 1,
        kind: "down",
        subject: "connection:1",
        label: "shop",
        event: "fired",
        detail: "shop does not answer: dial tcp 127.0.0.1:5432: connect: connection refused",
        delivered: 1,
        failed: 1,
        createdAt: ago(1312),
      },
      {
        id: 28,
        ruleId: 9,
        jobId: 3,
        kind: "backup_failed",
        subject: "job:3",
        label: "nightly-db",
        event: "fired",
        detail: `The run of nightly-db that started ${utc(failed)} failed: pg_dump: error: connection refused`,
        delivered: 0,
        failed: 0,
        kept: "cooldown",
        createdAt: new Date(failed + 4 * 60_000).toISOString(),
      },
    ],
    lastPass: ago(0.2),
    everySeconds: 30,
  }
}

const NOTHING = () => ({
  rules: [],
  subjects: [],
  events: [],
  lastPass: ago(0.2),
  everySeconds: 30,
})

type Sent = { method: string; path: string; body: Record<string, unknown> | undefined }

/**
 * The section's fixture with the alert routes answered over it, from a reading
 * the routes below change as the page writes to them.
 */
async function mockAlerts(
  page: Page,
  options: DatabaseMock & { alerts?: ReturnType<typeof watching>; failed?: boolean } = {},
) {
  await mockDatabases(page, options)
  const state = options.alerts ?? watching()
  const sent: Sent[] = []
  let next = 100
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const method = route.request().method()
    if (path === "/deploy/notifications") return route.fulfill({ json: CHANNELS })
    if (!path.startsWith("/databases/alerts")) return route.fallback()
    if (method === "GET") {
      if (options.failed) {
        return route.fulfill({
          status: 500,
          json: { error: { code: "internal", message: "The alert rules could not be read." } },
        })
      }
      return route.fulfill({ json: state })
    }
    const body = method === "DELETE" ? undefined : route.request().postDataJSON()
    sent.push({ method, path, body })
    const id = Number(/\/rules\/(\d+)/.exec(path)?.[1])
    if (path.endsWith("/test")) {
      return route.fulfill({ json: { delivered: 2, failed: 0, paused: 0, channels: 2 } })
    }
    if (method === "POST") {
      const made = rule(next++, { ...body })
      state.rules.push(made)
      return route.fulfill({ status: 201, json: made })
    }
    const at = state.rules.findIndex((r) => r.id === id)
    if (method === "DELETE") {
      state.rules.splice(at, 1)
      return route.fulfill({ status: 204, body: "" })
    }
    state.rules[at] = { ...state.rules[at], ...body }
    return route.fulfill({ json: state.rules[at] })
  })
  return { sent, state }
}

async function visit(page: Page, path = "/databases/1/alerts") {
  const listed = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/v1/databases/",
    { timeout: 45_000 },
  )
  await page.goto(path)
  await listed
}

const rules = (page: Page) => page.getByRole("region", { name: "Alert rules" })
const recent = (page: Page) => page.getByRole("region", { name: "Recent alerts" })
const ruleRow = (page: Page, sentence: string) =>
  rules(page).getByRole("listitem").filter({ hasText: sentence })

/** What a rule's status opens: what the server read, in its own words. */
const reading = (page: Page, kind: string) =>
  page.getByRole("dialog", { name: `What ${kind} read` })

test("enlarged alert rules retain an editable name, the full condition and their own status", async ({
  page,
}) => {
  await mockAlerts(page, { alerts: watching() })
  await page.setViewportSize({ width: 1440, height: 900 })
  await visit(page)
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  const edits = rules(page).getByRole("button", { name: /^Edit / })
  for (const edit of [edits.first(), edits.last()]) {
    await expect(edit).toBeVisible()
    expect(await edit.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(80)
    await edit.focus()
    await page.keyboard.press("Enter")
    await expect(page.getByRole("dialog", { name: "Edit alert" })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(edit).toBeFocused()
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 840 })
    const condition = ruleRow(page, "Backup missed").getByText(/no successful run/)
    await expect(condition).toBeVisible()
    expect(
      await condition.evaluate(
        (el) => el.parentElement!.scrollWidth <= el.parentElement!.clientWidth + 1,
      ),
    ).toBe(true)
    await expect(
      recent(page)
        .getByText(/connection refused/)
        .first(),
    ).toBeVisible()
  }
})

test.describe("database alerts on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("the database name and the fleet choice keep their own space at double text", async ({
    page,
  }) => {
    const name = "production-west-long-running-warehouse-primary"
    const { sent } = await mockAlerts(page, { rows: { 1: { name } } })
    await page.setViewportSize({ width: 320, height: 760 })
    await visit(page)
    await page.addStyleTag({ content: "html { font-size: 200% }" })
    await rules(page).getByRole("button", { name: "Add alert" }).click()
    const watch = page.getByRole("radiogroup", { name: "Which databases the alert watches" })
    const one = watch.getByRole("radio", { name, exact: true })
    const every = watch.getByRole("radio", { name: "Every database" })
    await expect(one).toBeChecked()
    for (const choice of [one, every]) {
      await expect(choice).toBeVisible()
      expect(
        await choice.evaluate((el) => {
          const label = document.createRange()
          label.selectNodeContents(el)
          const text = label.getBoundingClientRect()
          const row = el.getBoundingClientRect()
          return (
            row.height >= 44 &&
            text.left >= row.left - 1 &&
            text.right <= row.right + 1 &&
            text.top >= row.top - 1 &&
            text.bottom <= row.bottom + 1
          )
        }),
      ).toBe(true)
    }
    await every.tap()
    await expect(every).toBeChecked()
    await every.press("ArrowUp")
    await expect(one).toBeChecked()
    await expect(one).toBeFocused()
    expect(sent).toHaveLength(0)
  })

  test("editing keeps unavailable recipients and links a rejection to its field", async ({
    page,
  }) => {
    const alerts = watching()
    alerts.rules[0].channels = [76]
    const { sent } = await mockAlerts(page, { alerts })
    const attempts: number[][] = []
    await page.route("**/api/v1/databases/alerts/rules/11", (route) => {
      const { channels } = route.request().postDataJSON()
      attempts.push(channels)
      if (!channels.includes(76)) return route.fallback()
      return route.fulfill({
        status: 422,
        json: {
          error: { code: "invalid_alert", message: "Notification channel 76 does not exist." },
        },
      })
    })
    await visit(page)
    await page.addStyleTag({ content: "html { font-size: 150% }" })
    await page.getByRole("button", { name: /^Edit Disk filling up/ }).press("Enter")
    const sheet = page.getByRole("dialog", { name: "Edit alert" })
    const tell = sheet.getByRole("group", { name: "Tell", exact: true })
    await expect(tell).toContainText("Some selected channels aren’t listed")
    await expect(tell).toContainText("Choosing none tells every enabled channel.")
    await expect(tell).not.toContainText("None chosen")
    const missing = tell.getByRole("switch", { name: "Unavailable channel #76" })
    await expect(missing).toBeChecked()
    const cooldown = sheet.getByLabel("Cooldown in minutes")
    await cooldown.fill("invalid")
    // Keep the field and the draft through the space a keyboard takes and returns.
    await page.setViewportSize({ width: 390, height: 460 })
    await cooldown.scrollIntoViewIfNeeded()
    await expect(cooldown).toBeFocused()
    await expect(cooldown).toBeInViewport()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(cooldown).toHaveValue("invalid")
    const save = sheet.getByRole("button", { name: "Save alert" })
    await expect(save).toBeInViewport()
    await save.press("Enter")
    await expect(cooldown).toHaveAccessibleDescription("Between 0 min and 7 days.")
    await expect(cooldown).toHaveAttribute("aria-invalid", "true")
    expect(sent).toHaveLength(0)
    await cooldown.fill("15")
    await tell.getByRole("switch", { name: "on-call" }).press("Space")
    await expect(save).toBeInViewport()
    await save.press("Enter")
    await expect(sheet.getByRole("alert")).toContainText("Notification channel 76 does not exist.")
    expect(attempts).toEqual([[76, 4]])
    await missing.press("Space")
    await expect(missing).not.toBeChecked()
    await expect(missing).toBeFocused()
    await expect(tell).not.toContainText("aren’t listed")
    await save.press("Enter")
    await expect(sheet).toHaveCount(0)
    expect(sent).toMatchObject([
      {
        method: "PUT",
        path: "/databases/alerts/rules/11",
        body: { channels: [4], cooldownMinutes: 15, kind: "disk", threshold: 90, minutes: 5 },
      },
    ])
  })

  test("touching just below the firing status opens its reading and leaves the rule alone", async ({
    page,
  }) => {
    await mockAlerts(page)
    await visit(page)
    const status = ruleRow(page, "Disk filling up").getByRole("button", { name: /^Firing for/ })
    await expect(status).toBeVisible()
    await risen(page)
    const box = (await status.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 + 19)
    const detail = reading(page, "Disk filling up")
    await expectPhoneScreen(detail, "task", 390, 844)
    await expect(detail.getByText("What Disk filling up read", { exact: true })).toHaveCount(1)
    await expect(detail).toContainText("92% of the volume")
    await expect(page.getByRole("dialog")).toHaveCount(1)
    const close = await expectPhoneBack(detail, "Close")
    await close.tap()
    await expect(status).toBeFocused()
  })
})

test.describe("database alerts", () => {
  test("rules read as cards with where each stands, over what was told lately", async ({
    page,
  }) => {
    await mockAlerts(page)
    await visit(page)
    // The rail lists the page among the database's operations.
    await expect(page.getByRole("link", { name: "Alerts", exact: true }).first()).toBeVisible()
    // The page opens on its rules: no picture of the path a message takes.
    await expect(page.getByRole("list", { name: "Who is told about shop" })).toHaveCount(0)

    const disk = ruleRow(page, "Disk filling up")
    await expect(disk.getByText("above 90% for 5 min")).toBeVisible()
    // Said to the minute: a status that ticked seconds read as a clock.
    await expect(disk.getByText(/^Firing for \d+ min · 92% used$/)).toBeVisible()
    // The reading is drawn against the rule's line, beside the words.
    await expect(disk.getByRole("meter", { name: "92% used against a 90% line" })).toBeVisible()
    // What the server said about it is behind the status, not under the row.
    await expect(page.getByText(/of the volume shop-pgdata is used/)).toHaveCount(0)
    await disk.getByRole("button", { name: /^Firing for/ }).click()
    await expect(reading(page, "Disk filling up")).toContainText(
      "92% of the volume shop-pgdata is used (184.8 GB of 200.0 GB); the line is 90%.",
    )
    await expect(reading(page, "Disk filling up")).toContainText(/checked (just now|\d+s ago)/)
    await page.keyboard.press("Escape")
    await expect(rules(page).getByText("1 firing")).toBeVisible()
    // Where the messages go is its own phrase beside the count.
    await expect(rules(page).getByText("Goes to", { exact: true })).toBeVisible()
    // When this server last read it is said on the same line.
    await expect(rules(page).getByText(/^checked (just now|.+ ago)$/)).toBeVisible()

    await expect(
      ruleRow(page, "Connections near the limit").getByText(/Quiet · 32% of the limit/),
    ).toBeVisible()
    await expect(ruleRow(page, "Server down").getByText("no answer for 2 min")).toBeVisible()
    const missed = ruleRow(page, "Backup missed")
    await expect(missed).toContainText("no successful run 1 h after one is due · every database")
    await missed.getByRole("button", { name: /^Quiet/ }).click()
    await expect(reading(page, "Backup missed")).toContainText("follows nightly-db")
    // The status keeps the scope alongside the detailed reading.
    await expect(reading(page, "Backup missed")).toContainText("watches every database")
    await expect(reading(page, "Backup missed")).toContainText("The next run of nightly-db is due")
    await page.keyboard.press("Escape")
    // Firing first: the rule telling somebody is the one a reader came for.
    await expect(rules(page).getByRole("listitem").first()).toContainText("Disk filling up")

    await expect(recent(page).getByRole("listitem")).toHaveCount(4)
    await expect(recent(page).getByRole("listitem").first()).toContainText("told 2 channels")
    await expect(recent(page).getByText(/told 1 channel, 1 failed/)).toBeVisible()
    await expect(recent(page).getByText(/kept back by the cooldown/)).toBeVisible()
    await expect(recent(page).getByText(/rule removed/)).toBeVisible()
  })

  for (const width of [1280, 390]) {
    test(`at ${width} px every rule is one height, whatever it reads`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      const state = watching()
      // A rule that is paused, one with nothing here to read yet, and one whose
      // status runs long: none of them is a taller card than a quiet one.
      state.rules.push(
        rule(15, { kind: "replication", threshold: 60, minutes: 2, enabled: false }),
        rule(16, { kind: "backup_failed" }),
      )
      state.subjects[0] = { ...state.subjects[0], state: "held" }
      await mockAlerts(page, { alerts: state })
      await visit(page)
      await expect(ruleRow(page, "Backup failed")).toContainText("No backup job dumps it")
      await risen(page)
      const cards = rules(page).locator("[data-slot=choice-row]")
      await expect(cards).toHaveCount(6)
      const boxes = await cards.evaluateAll((rows) =>
        rows.map((row) => {
          const box = row.getBoundingClientRect()
          return { top: box.top, height: box.height }
        }),
      )
      const spread = (values: number[]) => Math.max(...values) - Math.min(...values)
      expect(spread(boxes.map((box) => box.height))).toBeLessThan(0.5)
      // Nothing hangs between two cards: each starts where the last one ended, plus the gap.
      expect(spread(boxes.slice(1).map((box, at) => box.top - boxes[at].top))).toBeLessThan(0.5)
      // No bar on a row of its own, and no sentence under one.
      await expect(page.getByText(/of the volume shop-pgdata is used/)).toHaveCount(0)
      const failed = recent(page)
        .getByRole("listitem")
        .filter({ hasText: "told 1 channel, 1 failed" })
      await expect(failed).toContainText("Server down")
      await expect(failed).toContainText("Fired")
      await expect(failed.getByText(state.events[2].detail)).toBeVisible()
      await expect(failed.getByRole("button", { name: /^Details for/ })).toHaveCount(0)
      const delivered = recent(page).getByRole("listitem").first()
      const height = (await delivered.boundingBox())!.height
      const name = "Details for Disk filling up on shop"
      await delivered.getByRole("button", { name }).click()
      await expect(page.getByRole("dialog", { name })).toContainText(state.events[0].detail)
      expect((await delivered.boundingBox())!.height).toBe(height)
      await page.keyboard.press("Escape")
      await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
    })
  }

  test("a card opens its rule's form, and its status opens what was read", async ({ page }) => {
    await mockAlerts(page)
    await visit(page)
    // The card's name is the control, and the press on the card is the pointer's larger target.
    await page.getByRole("button", { name: "Edit Disk filling up: above 90% for 5 min" }).click()
    const sheet = page.getByRole("dialog", { name: "Edit alert" })
    await expect(sheet.getByLabel("Alert line")).toHaveValue("90")
    await sheet.getByRole("button", { name: "Cancel" }).click()
    await expect(sheet).toHaveCount(0)
    // A press on the status is the status's own: it does not open the form as well.
    await ruleRow(page, "Server down")
      .getByRole("button", { name: /^Quiet/ })
      .click()
    await expect(reading(page, "Server down")).toContainText("shop answers.")
    await expect(page.getByRole("dialog", { name: "Edit alert" })).toHaveCount(0)
  })

  test("a new rule is added from a form that speaks it back", async ({ page }) => {
    const { sent } = await mockAlerts(page)
    await visit(page)
    await rules(page).getByRole("button", { name: "Add alert" }).click()
    const sheet = page.getByRole("dialog", { name: "Add alert" })
    await expect(sheet).toBeVisible()
    await sheet
      .getByRole("radiogroup", { name: "Alert kind" })
      .getByRole("radio", { name: /^Replication behind/ })
      .click()
    // The unit sits inside the line's own edge.
    await expect(sheet.getByText("s", { exact: true })).toBeVisible()
    await sheet.getByLabel("Alert line").fill("30")
    await sheet.getByRole("switch", { name: /on-call/ }).click()
    await expect(
      sheet.getByText("Replication behind: more than 30 s behind for 2 min, or stopped."),
    ).toBeVisible()
    await sheet.getByRole("button", { name: "Add alert" }).click()
    await expect(sheet).toHaveCount(0)
    expect(sent.at(-1)).toMatchObject({
      method: "POST",
      path: "/databases/alerts/rules",
      body: {
        connectionId: 1,
        kind: "replication",
        threshold: 30,
        minutes: 2,
        cooldownMinutes: 30,
        notifyRecovery: true,
        channels: [4],
      },
    })
    await expect(
      ruleRow(page, "Replication behind").getByText("more than 30 s behind for 2 min, or stopped"),
    ).toBeVisible()

    // A rule for every database is offered every kind, and saved for none in particular.
    await rules(page).getByRole("button", { name: "Add alert" }).click()
    const again = page.getByRole("dialog", { name: "Add alert" })
    await again
      .getByRole("radiogroup", { name: "Which databases the alert watches" })
      .getByRole("radio", { name: "Every database" })
      .click()
    await again
      .getByRole("radiogroup", { name: "Alert kind" })
      .getByRole("radio", { name: /^Backup failed/ })
      .click()
    await again.getByLabel("Cooldown in minutes").fill("abc")
    await again.getByRole("button", { name: "Add alert" }).click()
    // Refused before it is sent, beside the field that caused it.
    await expect(again.getByText("Between 0 min and 7 days.")).toBeVisible()
    await again.getByLabel("Cooldown in minutes").fill("0")
    await again.getByRole("button", { name: "Add alert" }).click()
    await expect(again).toHaveCount(0)
    expect(sent.at(-1)?.body).toMatchObject({
      connectionId: null,
      kind: "backup_failed",
      cooldownMinutes: 0,
    })
  })

  test("a test says where it went, and a rule is paused only once that is confirmed", async ({
    page,
  }) => {
    const { sent } = await mockAlerts(page)
    await visit(page)
    const menu = () =>
      page.getByRole("button", { name: "Actions for Disk filling up: above 90% for 5 min" })
    await menu().click()
    await page.getByRole("menuitem", { name: "Send test" }).click()
    await expect(page.getByText("Test sent to 2 channels")).toBeVisible()
    expect(sent.at(-1)).toMatchObject({ method: "POST", path: "/databases/alerts/rules/11/test" })

    await menu().click()
    await page.getByRole("menuitem", { name: "Pause" }).click()
    const confirm = page
      .getByRole("alertdialog")
      .or(page.getByRole("dialog", { name: "Pause alert" }))
    await expect(confirm.getByText("Disk filling up: above 90% for 5 min")).toBeVisible()
    await confirm.getByRole("button", { name: "Pause alert" }).click()
    await expect(ruleRow(page, "Disk filling up").getByText("Paused")).toBeVisible()
    expect(sent.at(-1)).toMatchObject({
      method: "PUT",
      path: "/databases/alerts/rules/11",
      body: { kind: "disk", threshold: 90, minutes: 5, connectionId: 1, enabled: false },
    })
  })

  test("with no rule, the first starts from a card of what the engine can be watched for", async ({
    page,
  }) => {
    await mockAlerts(page, { alerts: NOTHING() })
    await visit(page)
    await expect(
      page.getByText(
        "Nobody is told when shop stops answering, fills its disk or misses a backup.",
      ),
    ).toBeVisible()
    await expect(recent(page).getByText("Nothing has been told about shop yet.")).toBeVisible()
    // The channels a first rule would tell are named as they are, not as something to add.
    await expect(rules(page)).toContainText("A first alert tells on-call · ops mail.")
    await rules(page)
      .getByRole("button", { name: /^Disk filling up/ })
      .click()
    const sheet = page.getByRole("dialog", { name: "Add alert" })
    await expect(sheet.getByLabel("Alert line")).toHaveValue("90")
    await sheet.getByRole("button", { name: "Cancel" }).click()

    // A file has no server: only its backups can be watched.
    await visit(page, "/databases/7/alerts")
    const cards = rules(page).getByRole("button")
    await expect(cards.filter({ hasText: "Backup failed" })).toBeVisible()
    await expect(cards.filter({ hasText: "Server down" })).toHaveCount(0)
  })

  test("a read that failed says so in the page's place", async ({ page }) => {
    await mockAlerts(page, { failed: true })
    await visit(page)
    await expect(rules(page).getByRole("alert")).toContainText("The alert rules could not be read.")
    await expect(recent(page)).toHaveCount(0)
  })

  test("a viewer reads the rules and is offered nothing to change", async ({ page }) => {
    await mockAlerts(page, { viewer: true })
    await visit(page)
    await expect(
      ruleRow(page, "Disk filling up").getByText(/Firing for \d+ min · 92% used/),
    ).toBeVisible()
    await expect(page.getByRole("button", { name: "Add alert" })).toHaveCount(0)
    // The strip's own menu is the database's, not a rule's.
    await expect(rules(page).getByRole("button", { name: /^Actions for/ })).toHaveCount(0)
    // A card that cannot be opened is not drawn as one that can: no control on its name.
    await expect(rules(page).getByRole("button", { name: /^Edit / })).toHaveCount(0)
    // What was read is still the viewer's to read.
    await ruleRow(page, "Disk filling up")
      .getByRole("button", { name: /^Firing for/ })
      .click()
    await expect(reading(page, "Disk filling up")).toContainText("shop-pgdata")
    await page.keyboard.press("Escape")

    await page.unrouteAll({ behavior: "ignoreErrors" })
    await mockAlerts(page, { viewer: true, alerts: NOTHING() })
    await visit(page)
    await expect(page.getByText("No alert watches shop")).toBeVisible()
    await expect(rules(page).getByRole("button")).toHaveCount(0)
  })

  test("at 390 px the page reads down without a sideways scroll", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockAlerts(page)
    await visit(page)
    await expect(
      ruleRow(page, "Disk filling up").getByText(/Firing for \d+ min · 92% used/),
    ).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    expect(
      await page.locator("[data-slot=page]").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true)
  })

  test("at 390 px a recent alert keeps a long rule, subject and removed state readable without detail", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const state = watching()
    const label = "production-analytics-primary-cluster"
    state.events.unshift({
      id: 32,
      ruleId: 999,
      connectionId: 1,
      kind: "connections",
      subject: "connection:1",
      label,
      event: "fired",
      detail: "",
      delivered: 1,
      failed: 0,
      createdAt: ago(1),
    })
    await mockAlerts(page, { alerts: state })
    await visit(page)

    const row = recent(page).getByRole("listitem").filter({ hasText: label })
    await expect(row).toBeVisible()
    await expect(row).toContainText("Fired")
    await expect(row.getByRole("button")).toHaveCount(0)

    const rowBox = (await row.boundingBox())!
    for (const text of ["Connections near the limit", `${label} · rule removed`]) {
      const part = row.getByText(text, { exact: true })
      await expect(part).toBeVisible()
      const metrics = await part.evaluate((el) => {
        const style = getComputedStyle(el)
        const box = el.getBoundingClientRect()
        return {
          textOverflow: style.textOverflow,
          overflowX: style.overflowX,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          right: box.right,
        }
      })
      expect(metrics.textOverflow).not.toBe("ellipsis")
      expect(metrics.overflowX).toBe("visible")
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1)
      expect(metrics.right).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1)
    }

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
  })

  test("screenshots @shots", async ({ page }) => {
    test.skip(!process.env.JD_SHOTS, "set JD_SHOTS to a directory to take the screenshots")
    const dir = process.env.JD_SHOTS
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockAlerts(page)
    await visit(page)
    await expect(
      ruleRow(page, "Disk filling up").getByText(/Firing for \d+ min · 92% used/),
    ).toBeVisible()
    await page.screenshot({ path: `${dir}/alerts-firing-1440.png` })

    await rules(page).getByRole("button", { name: "Add alert" }).click()
    const sheet = page.getByRole("dialog", { name: "Add alert" })
    await sheet
      .getByRole("radiogroup", { name: "Alert kind" })
      .getByRole("radio", { name: /^Replication behind/ })
      .click()
    await sheet.getByLabel("Alert line").fill("30")
    await sheet.getByRole("switch", { name: /on-call/ }).click()
    await expect(sheet.getByText(/more than 30 s behind/)).toBeVisible()
    // Off the switch it pressed, or its hover reads as a choice.
    await page.mouse.move(0, 0)
    await page.screenshot({ path: `${dir}/alerts-add-1440.png` })
    await sheet.getByRole("button", { name: "Cancel" }).click()

    await page
      .getByRole("button", { name: "Actions for Disk filling up: above 90% for 5 min" })
      .click()
    const menu = page.getByRole("menu")
    await expect(menu.getByRole("menuitem", { name: "Send test" })).toBeVisible()
    await menu.evaluate((el) =>
      Promise.all(
        el
          .getAnimations({ subtree: true })
          .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
          .map((animation) => animation.finished),
      ),
    )
    await page.screenshot({ path: `${dir}/alerts-menu-1440.png` })
    await page.keyboard.press("Escape")

    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await expect(
      ruleRow(page, "Disk filling up").getByText(/Firing for \d+ min · 92% used/),
    ).toBeVisible()
    await page.screenshot({ path: `${dir}/alerts-firing-390.png` })

    await page.unrouteAll({ behavior: "ignoreErrors" })
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockAlerts(page, { alerts: NOTHING() })
    await visit(page)
    await expect(page.getByText(/Nobody is told when shop stops answering/)).toBeVisible()
    await page.screenshot({ path: `${dir}/alerts-empty-1440.png` })

    await page.unrouteAll({ behavior: "ignoreErrors" })
    await mockAlerts(page, { viewer: true })
    await visit(page)
    await expect(
      ruleRow(page, "Disk filling up").getByText(/Firing for \d+ min · 92% used/),
    ).toBeVisible()
    await page.screenshot({ path: `${dir}/alerts-viewer-1440.png` })
  })
})
