import { expect, test, type Page } from "@playwright/test"
import { ALL } from "./docker-containers-fixture"
import { box, mockBulkHost, released } from "./docker-containers-bulk-fixture"
import { showcaseFleet } from "./deploy-fixture"

/**
 * The Containers page's bulk verbs against what a real server answers
 * (`docker-containers-bulk-fixture`): the destructive budget that refuses
 * past ten calls, a container that will not stop, a dashboard whose compose
 * project is not called `just-dashboard`, a fleet that fails before it
 * answers, staging and preview environments, and a containers socket that
 * fails before its first list. And what the choice does around them: let go
 * when the list changes or narrows, the keyboard handed back to the list when
 * the bar closes, the verbs in the palette.
 */

const rows = (page: Page) => page.locator("[role=row][data-workspace-item]")
const row = (page: Page, name: string) => page.locator(`[role=row][data-workspace-name="${name}"]`)
const nameOf = (page: Page, name: string) => row(page, name).locator("[data-workspace-primary]")
const bar = (page: Page) => page.getByRole("region", { name: "Chosen containers" })
const toasts = (page: Page) => page.locator("[data-sonner-toast]")
const choose = (page: Page, name: string) =>
  page.getByRole("checkbox", { name: `Choose ${name}`, exact: true })

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
})

test("the last row can scroll above the bulk commands and Clear returns the space", async ({
  page,
}) => {
  const containers = Array.from({ length: 24 }, (_, i) => box(`app-${i}`, i))
  await mockBulkHost(page, { containers })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(containers.length)
  const frame = page.locator("[data-slot=page]")
  await expect(frame).toHaveCSS("padding-bottom", "32px")
  await choose(page, "app-0").click()
  await expect(bar(page)).toBeVisible()
  await expect
    .poll(async () => {
      await page.locator("[data-workspace-shell-scroll]").evaluate((shell) => {
        shell.scrollTop = shell.scrollHeight
      })
      const last = (await rows(page).last().boundingBox())!
      return (await bar(page).boundingBox())!.y - last.y - last.height
    })
    .toBeGreaterThanOrEqual(7)
  await bar(page).getByRole("button", { name: "Clear" }).click()
  await expect(frame).toHaveCSS("padding-bottom", "32px")
})

test("a Stop past the destructive budget waits it out: one toast, and only the failure stays chosen", async ({
  page,
}) => {
  test.setTimeout(90_000)
  const apps = Array.from({ length: 16 }, (_, i) => box(`app-${String(i + 1).padStart(2, "0")}`, i))
  const mocks = await mockBulkHost(page, { containers: apps, burst: 10, failing: ["app-07"] })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(apps.length)

  await page.getByRole("checkbox", { name: "Choose every container shown" }).click()
  await bar(page).getByRole("button", { name: "Stop 16 containers", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: "Stop 16" }).click()
  // The dialog counts them through while the budget makes them wait.
  await expect(dialog).toContainText(/\d+ of 16 stopped/)
  await expect(dialog).toHaveCount(0, { timeout: 60_000 })

  // The budget refused some, and each went through once it let them.
  expect(mocks.calls.filter((call) => call.status === 429).length).toBeGreaterThan(0)
  expect([...mocks.actions].sort()).toEqual(
    apps.filter((c) => c.name !== "app-07").map((c) => `${c.name}/stop`),
  )
  // One toast, naming the one that failed and why, and no "completed" beside it.
  await expect(toasts(page)).toHaveCount(1)
  await expect(toasts(page)).toContainText("Could not stop app-07 (15 stopped)")
  await expect(toasts(page)).toContainText("device or resource busy")
  // It alone stays chosen, to be tried again.
  await expect(bar(page)).toContainText("1 container chosen")
  // Said by its box and its fill: a table's rows carry no aria-selected.
  await expect(choose(page, "app-07")).toBeChecked()
  await expect(row(page, "app-07")).toHaveAttribute("data-chosen", "true")
  await expect(page.locator("[role=row][data-chosen]")).toHaveCount(1)
})

test("Restart reaches what runs, lets go of the choice, and hands the keyboard to the list", async ({
  page,
}) => {
  const mocks = await mockBulkHost(page)
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)

  for (const name of ["shop-web", "shop-api", "mailhog"]) await choose(page, name).click()
  await expect(bar(page)).toContainText("3 containers chosen")
  await bar(page).getByRole("button", { name: "Restart 2 containers", exact: true }).focus()
  await page.keyboard.press("Enter")
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("Restart 2 containers")
  await dialog.getByRole("button", { name: "Restart 2" }).click()

  await expect
    .poll(() => [...mocks.actions].sort())
    .toEqual(["shop-api/restart", "shop-web/restart"])
  await expect(bar(page)).toHaveCount(0)
  await expect(toasts(page)).toHaveCount(1)
  await expect(toasts(page)).toContainText("2 containers restarted")
  // The first of them in the list, rather than the top of the document.
  await expect(nameOf(page, "shop-api")).toBeFocused()

  // Opened at once, the container's page is not handed this page's landing:
  // no field on the next page takes the keyboard the reader pressed Enter with.
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/docker\/containers\/[0-9a-f]+/)
  await expect(page.locator("[data-slot=page-context]")).toBeVisible()
  // Fixed wait for a non-event: no field on the next page takes the keyboard.
  await page.waitForTimeout(1_000)
  expect(
    await page.evaluate(() => Boolean(document.activeElement?.matches("input, textarea"))),
  ).toBe(false)
})

test("Clear and Escape let go from the bar, and the keyboard lands on the list", async ({
  page,
}) => {
  await mockBulkHost(page)
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)

  await choose(page, "shop-web").click()
  await choose(page, "shop-api").click()
  await bar(page).getByRole("button", { name: "Clear" }).click()
  await expect(bar(page)).toHaveCount(0)
  await expect(nameOf(page, "shop-api")).toBeFocused()

  // Escape in the dialog puts the dialog away and keeps the choice.
  await choose(page, "shop-cache").click()
  await bar(page).getByRole("button", { name: "Stop 1 container", exact: true }).click()
  await expect(page.getByRole("dialog")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(bar(page)).toContainText("1 container chosen")

  // Escape on the bar, which is drawn outside the page's own element.
  await bar(page).getByRole("button", { name: "Stop 1 container", exact: true }).focus()
  await page.keyboard.press("Escape")
  await expect(bar(page)).toHaveCount(0)
  await expect(nameOf(page, "shop-cache")).toBeFocused()
})

test("after a Remove the keyboard goes to the box that chooses every container", async ({
  page,
}) => {
  const mocks = await mockBulkHost(page)
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)

  await choose(page, "mailhog").click()
  await bar(page).getByRole("button", { name: "Remove 1 container", exact: true }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Remove 1" }).click()
  await expect.poll(() => mocks.actions).toEqual(["mailhog/remove"])
  await expect(bar(page)).toHaveCount(0)
  await expect(page.getByRole("checkbox", { name: "Choose every container shown" })).toBeFocused()
})

test("the palette reaches the verbs for what is chosen, and the keyboard comes back to the list", async ({
  page,
}) => {
  const mocks = await mockBulkHost(page)
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)

  await choose(page, "shop-web").click()
  await choose(page, "shop-api").click()
  await page.keyboard.press("ControlOrMeta+k")
  const palette = page.getByRole("dialog", { name: "Command palette" })
  await palette.getByRole("combobox", { name: "Search dashboard" }).fill("chosen")
  await palette.getByRole("option", { name: /Stop 2 chosen containers/ }).click()
  const dialog = page.getByRole("dialog", { name: "Stop 2 containers" })
  await dialog.getByRole("button", { name: "Stop 2" }).click()
  await expect.poll(() => [...mocks.actions].sort()).toEqual(["shop-api/stop", "shop-web/stop"])
  // The dialog's opener was the palette's option, long gone: the keyboard
  // goes to the first of them in the list rather than the document.
  await expect(bar(page)).toHaveCount(0)
  await expect(nameOf(page, "shop-api")).toBeFocused()
})

test("a run that fails where its verb now reaches nothing hands the keyboard to Clear", async ({
  page,
}) => {
  const job = box("job", 1, { state: "exited", status: "Exited (0) 1 hour ago", uptimeSeconds: 0 })
  const mocks = await mockBulkHost(page, {
    containers: [job, box("web", 2)],
    failing: ["job"],
    slowMs: 1_500,
  })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(2)
  await choose(page, "job").click()
  // From the palette, with the keyboard on nothing, so the run hands it back.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press("ControlOrMeta+k")
  const palette = page.getByRole("dialog", { name: "Command palette" })
  await palette.getByRole("combobox", { name: "Search dashboard" }).fill("chosen")
  await palette.getByRole("option", { name: /Start 1 chosen container/ }).click()
  // Its Start fails, but it came up meanwhile: Start reaches nothing now. The
  // frame waits for the request to be on its way: sent before it, Start would
  // reach nothing from the outset and never fail.
  await expect.poll(() => mocks.calls.map((c) => `${c.name}/${c.action}`)).toContain("job/start")
  mocks.send([{ ...job, state: "running", status: "Up 1 second" }, box("web", 2)])
  await expect(toasts(page)).toContainText("Could not start job")
  await expect(bar(page)).toContainText("1 container chosen")
  await expect(bar(page).getByRole("button", { name: "Clear" })).toBeFocused()
})

test("a Remove that empties what is shown leaves the keyboard on the empty state, not the document", async ({
  page,
}) => {
  const containers = [
    box("web-a", 1),
    box("web-b", 2),
    box("old-job", 3, { state: "exited", status: "Exited (0) 2 days ago", uptimeSeconds: 0 }),
  ]
  const mocks = await mockBulkHost(page, { containers, live: true })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(3)

  await page.getByRole("button", { name: /^Stopped/ }).click()
  await expect(rows(page)).toHaveCount(1)
  await page.getByRole("checkbox", { name: "Choose every container shown" }).click()
  await bar(page).getByRole("button", { name: "Remove 1 container", exact: true }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Remove 1" }).click()
  await expect.poll(() => mocks.actions).toEqual(["old-job/remove"])
  // The socket's next list has it gone, and the list with it.
  await expect(page.getByText("Nothing matches those filters")).toBeVisible()
  await expect(page.getByRole("button", { name: "Clear filters" })).toBeFocused()
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false)
})

test("a run holds the bar and the choice: no second press, no palette verbs, no Escape", async ({
  page,
}) => {
  test.setTimeout(60_000)
  const stopped = Array.from({ length: 6 }, (_, i) =>
    box(`job-${i + 1}`, i, { state: "exited", status: "Exited (0) 1 hour ago", uptimeSeconds: 0 }),
  )
  const containers = [...stopped, box("web", 9)]
  const mocks = await mockBulkHost(page, { containers, slowMs: 4_000 })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(containers.length)
  // Words in the search that every row matches (the image), which a run must keep.
  const search = page.getByPlaceholder("Name, image or project")
  await search.fill("alpine")
  await expect(rows(page)).toHaveCount(containers.length)

  // The bar's status arrives empty, and its words after it: a live region
  // that comes with its words is often not read.
  await page.evaluate(() => {
    const seen: { inserted?: string | null } = {}
    ;(window as unknown as { statusSeen: typeof seen }).statusSeen = seen
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof HTMLElement) || seen.inserted !== undefined) continue
          const status = node.matches("[role=status].sr-only")
            ? node
            : node.querySelector("[role=status].sr-only")
          if (status) seen.inserted = status.textContent
        }
      }
    }).observe(document.body, { childList: true, subtree: true })
  })
  for (const each of stopped) await choose(page, each.name).click()
  expect(
    await page.evaluate(
      () => (window as unknown as { statusSeen: { inserted?: string } }).statusSeen.inserted,
    ),
  ).toBe("")
  // The bar is no live region of its own: one status says what is chosen.
  const status = bar(page).locator("[role=status].sr-only")
  await expect(bar(page)).not.toHaveAttribute("aria-live", /./)
  await expect(status).toHaveText("6 containers chosen")
  await bar(page).getByRole("button", { name: "Start 6 containers", exact: true }).click()
  // Four go at once and each takes four seconds: the bar counts them through.
  for (const verb of ["Start", "Restart", "Stop", "Remove", "Clear"]) {
    await expect(bar(page).getByRole("button", { name: new RegExp(`^${verb}`) })).toBeDisabled()
  }
  await expect(bar(page)).toContainText("Starting 6 containers…")
  await expect(status).toHaveText("Starting 6 containers…")
  // Ticked while it runs, and kept when it ends.
  await choose(page, "web").click()
  await expect(choose(page, "web")).toBeChecked()
  // Escape in the list lets nothing go while the run holds it.
  await nameOf(page, "web").focus()
  await page.keyboard.press("Escape")
  await expect(choose(page, "job-1")).toBeChecked()
  // Nor in the search: its words would be a new list, and let go of the run's choice.
  await search.focus()
  await page.keyboard.press("Escape")
  await expect(search).toHaveValue("alpine")
  await expect(choose(page, "job-1")).toBeChecked()
  // The palette has no verb for what is chosen until it ends.
  await page.keyboard.press("ControlOrMeta+k")
  const palette = page.getByRole("dialog", { name: "Command palette" })
  await palette.getByRole("combobox", { name: "Search dashboard" }).fill("chosen")
  await expect(palette.getByRole("option", { name: /chosen container/ })).toHaveCount(0)
  // The first Escape clears the palette's words, the second closes it.
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")
  await expect(palette).toHaveCount(0)
  await expect(bar(page)).toContainText(/\d+ of 6 started/, { timeout: 15_000 })
  // The count goes through on the bar, not to a screen reader at each step.
  await expect(status).toHaveText("Starting 6 containers…")

  await expect.poll(() => mocks.actions.length, { timeout: 30_000 }).toBe(6)
  // What it was started on is let go of; what was ticked since stays.
  await expect(bar(page)).toContainText("1 container chosen")
  await expect(status).toHaveText("1 container chosen")
  await expect(choose(page, "web")).toBeChecked()
  await expect(choose(page, "job-1")).not.toBeChecked()
})

test("after a refusal the run goes one at a time, and opens out again once the budget keeps up", async ({
  page,
}) => {
  test.setTimeout(90_000)
  const apps = Array.from({ length: 16 }, (_, i) => box(`app-${String(i + 1).padStart(2, "0")}`, i))
  const mocks = await mockBulkHost(page, { containers: apps, refusals: 1, slowMs: 400 })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(apps.length)

  await page.getByRole("checkbox", { name: "Choose every container shown" }).click()
  await bar(page).getByRole("button", { name: "Stop 16 containers", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: "Stop 16" }).click()
  await expect(dialog).toHaveCount(0, { timeout: 60_000 })
  expect([...mocks.actions].sort()).toEqual(apps.map((c) => `${c.name}/stop`))

  // The calls sent once the first four (one of them refused) are over: one
  // lane while the refusal is fresh, then the four again. Without the opening
  // out, never more than two are in flight then: the one lane, and the
  // refused call sent again.
  const first = [...mocks.spans].sort((a, b) => a.start - b.start).slice(0, 4)
  expect(first.filter((span) => span.status === 429)).toHaveLength(1)
  const over = Math.max(...first.map((span) => span.end))
  const after = mocks.spans.filter((span) => span.status === 200 && span.start >= over)
  const peak = Math.max(
    ...after.map((span) => after.filter((o) => o.start <= span.start && o.end > span.start).length),
  )
  expect(peak).toBeGreaterThanOrEqual(3)
})

test("one owner is a plain list with no List / By project, and the groups come back with more", async ({
  page,
}) => {
  const mocks = await mockBulkHost(page)
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)
  await page.getByRole("radio", { name: "By project" }).click()
  const groups = page.locator("[data-slot=container-list] [role=rowgroup][aria-label]")
  await expect(groups.first()).toBeVisible()

  // Everything now nobody's: one owner, so no toggle and no group round it.
  const solo = [box("solo-a", 1), box("solo-b", 2)]
  mocks.send(solo)
  await expect(rows(page)).toHaveCount(2)
  await expect(groups).toHaveCount(0)
  await expect(page.getByRole("radio", { name: "By project" })).toHaveCount(0)

  // More than one again, and the remembered view is back.
  mocks.send(ALL)
  await expect(rows(page)).toHaveCount(ALL.length)
  await expect(page.getByRole("radio", { name: "By project" })).toBeChecked()
  await expect(groups.first()).toBeVisible()
})

test("a row's wash stays while its menu is open, and a press in the menu on a phone opens nothing", async ({
  page,
}) => {
  await mockBulkHost(page)
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)

  const web = row(page, "shop-web")
  const ground = () => web.evaluate((el) => getComputedStyle(el).backgroundColor)
  // The row's ground once its colour transition has run out.
  const settled = async () => {
    await web.evaluate((el) =>
      Promise.allSettled(el.getAnimations().map((animation) => animation.finished)),
    )
    return ground()
  }
  // The wash the pointer gives the row, and the row at rest.
  await web.hover()
  const wash = await settled()
  expect(wash).not.toBe("rgba(0, 0, 0, 0)")
  await page.mouse.move(0, 0)
  await expect.poll(settled).toBe("rgba(0, 0, 0, 0)")
  // Opened from the keyboard, with the pointer nowhere near the row.
  await web.getByRole("button", { name: "More actions" }).focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("menu")).toBeVisible()
  await expect.poll(settled).toBe(wash)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)

  // On a phone: a press on the menu's own padding is not a press on the row.
  await page.setViewportSize({ width: 390, height: 844 })
  const phoneRow = page.locator('[data-slot=container-list] li[data-workspace-name="shop-web"]')
  await phoneRow.getByRole("button", { name: "More actions" }).click()
  const menu = page.getByRole("menu")
  await expect(menu).toBeVisible()
  await menu.click({ position: { x: 40, y: 2 } })
  await expect(page).toHaveURL(/\/docker\/containers$/)
})

test("a big fleet is asked once about an id nobody names, environments only, a burst at a time", async ({
  page,
}) => {
  test.setTimeout(90_000)
  const extra = Array.from({ length: 70 }, (_, i) => ({
    ...showcaseFleet[0],
    id: 1000 + i,
    name: `app-${i}`,
    environmentId: 3000 + i,
  }))
  const projects = [...showcaseFleet, ...extra]
  const containers = [...ALL, box("jd-e999-r1", 30, { labels: released(999, 1) })]
  const mocks = await mockBulkHost(page, { containers, projects })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(containers.length)

  // Every project's environments once, and no previews: the id is no preview's.
  await expect.poll(() => mocks.lookups.length, { timeout: 60_000 }).toBe(projects.length)
  expect(mocks.lookups.every((each) => each.path.endsWith("/environments"))).toBe(true)
  expect(new Set(mocks.lookups.map((each) => each.path)).size).toBe(projects.length)
  // Twenty, then a pause: the 21st read went most of the pause after the first.
  const times = mocks.lookups.map((each) => each.at).sort((a, b) => a - b)
  expect(times[20] - times[0]).toBeGreaterThanOrEqual(2_000)
  await expect(row(page, "jd-e999-r1")).toContainText("Environment 999")

  // Opening a container asks nobody again: the tab knows every project answered.
  await nameOf(page, "jd-e999-r1").click()
  await expect(page).toHaveURL(/\/docker\/containers\/[0-9a-f]{64}/)
  await expect(page.locator("[data-slot=page-context]")).toBeVisible()
  // Fixed wait for a non-event: opening a container asks nobody again.
  await page.waitForTimeout(1_500)
  expect(mocks.lookups.length).toBe(projects.length)
})

test("a staging environment added while the page is open is named without a reload", async ({
  page,
}) => {
  test.setTimeout(90_000)
  const created = new Date().toISOString()
  const production = {
    id: 110,
    name: "Production",
    slug: "production",
    kind: "production",
    createdAt: created,
  }
  const environments: Record<number, object[]> = { 10: [production] }
  const containers = [...ALL, box("jd-e999-r1", 30, { labels: released(999, 1) })]
  const mocks = await mockBulkHost(page, { containers, environments })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(containers.length)
  // Every project was asked about 999 a moment ago.
  await expect.poll(() => mocks.lookups.length, { timeout: 30_000 }).toBe(showcaseFleet.length)

  // Staging is added in another tab, and its container comes up.
  environments[10] = [
    production,
    { id: 120, name: "Staging", slug: "staging", kind: "staging", createdAt: created },
  ]
  mocks.send([...containers, box("jd-e120-r1", 31, { labels: released(120, 1) })])
  await expect(row(page, "jd-e120-r1")).toContainText("status-page · Staging", { timeout: 20_000 })
})

test("what is chosen is let go of when the search, the state or the project changes, not the view", async ({
  page,
}) => {
  await mockBulkHost(page)
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)

  // Chosen under one search, a Remove under the next would reach both.
  await choose(page, "mailhog").click()
  await choose(page, "shop-web").click()
  await expect(bar(page)).toContainText("2 containers chosen")
  await page.getByPlaceholder("Name, image or project").fill("shop")
  await expect(bar(page)).toHaveCount(0)

  await choose(page, "shop-web").click()
  await page.getByRole("radio", { name: "By project" }).click()
  await expect(bar(page)).toContainText("1 container chosen")
  await expect(choose(page, "shop-web")).toBeChecked()

  await page.getByRole("button", { name: /^Running/ }).click()
  await expect(bar(page)).toHaveCount(0)

  await choose(page, "shop-web").click()
  await expect(bar(page)).toContainText("1 container chosen")
  await page.getByRole("button", { name: "Project: every project" }).click()
  await page.getByRole("menuitemradio", { name: /^shop\s?\d+$/ }).click()
  await expect(bar(page)).toHaveCount(0)
})

test("Escape in the search takes its words first, and the choice after", async ({ page }) => {
  await mockBulkHost(page)
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)

  const search = page.getByPlaceholder("Name, image or project")
  await search.fill("shop")
  await choose(page, "shop-web").click()
  await expect(bar(page)).toContainText("1 container chosen")
  await search.focus()
  await page.keyboard.press("Escape")
  await expect(search).toHaveValue("")
  // A new search is a new list, so the choice goes with the words.
  await expect(bar(page)).toHaveCount(0)

  await choose(page, "shop-web").click()
  await nameOf(page, "shop-web").focus()
  await page.keyboard.press("Escape")
  await expect(bar(page)).toHaveCount(0)
})

test("a fleet that keeps failing is asked again five times, then waits for the next caller", async ({
  page,
}) => {
  await page.clock.install()
  const mocks = await mockBulkHost(page, { fleet: [502] })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)
  // The next timer starts only once the real request has failed. Jump past the longest
  // retry delay between reads without replaying a minute of animation frames.
  await expect
    .poll(
      async () => {
        await page.clock.fastForward(60_000)
        return mocks.fleetReads.length
      },
      { intervals: [100], timeout: 10_000 },
    )
    .toBe(6)
  // Give an uncapped retry several more chances to arrive.
  for (let minute = 0; minute < 3; minute++) {
    await page.clock.fastForward(60_000)
    // Fixed wait: the clock advances the retry, but the network runs in real time.
    await page.waitForTimeout(100)
  }
  expect(mocks.fleetReads).toHaveLength(6)
})

test("the dashboard under a project of another name is still left out, and is no project", async ({
  page,
}) => {
  const containers = [
    box("jd-prod-backend-1", 1, {
      image: "just-dashboard-backend:latest",
      composeStack: "jd-prod",
      composeService: "backend",
    }),
    box("jd-prod-frontend-1", 2, {
      image: "just-dashboard-frontend:latest",
      composeStack: "jd-prod",
      composeService: "frontend",
    }),
    box("jd-prod-caddy-1", 3, {
      image: "caddy:2-alpine",
      composeStack: "jd-prod",
      composeService: "caddy",
    }),
    box("tools-worker-1", 4, { composeStack: "tools", composeService: "worker" }),
    box("solo", 5),
  ]
  const mocks = await mockBulkHost(page, { containers })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(containers.length)

  await expect(
    row(page, "jd-prod-caddy-1").getByRole("button", {
      name: /only the Just Dashboard containers/,
    }),
  ).toBeVisible()
  // The facts count the server's projects: tools, not the dashboard.
  await expect(page.getByText("1 project", { exact: true })).toBeVisible()

  await page.getByRole("checkbox", { name: "Choose every container shown" }).click()
  await expect(bar(page)).toContainText(
    "The dashboard's own containers are skipped by Restart, Stop and Remove",
  )
  await bar(page).getByRole("button", { name: "Stop 2 containers", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText(
    "left out: jd-prod-backend-1, jd-prod-frontend-1, jd-prod-caddy-1",
  )
  await dialog.getByRole("button", { name: "Stop 2" }).click()
  await expect.poll(() => [...mocks.actions].sort()).toEqual(["solo/stop", "tools-worker-1/stop"])
})

// Known to the server by the data directory its backend mounts, which
// nothing listed says: no role label, images of its own name, a project of
// another name. The listing carries the server's word (`own`), and the list
// holds the dashboard to it, as the Stacks pages withhold its verbs.
test("a dashboard only the server knows is left out of the bulk verbs too", async ({ page }) => {
  const containers = [
    box("ops-panel-api-1", 1, {
      image: "registry.example.com/ops/panel:3",
      composeStack: "ops-panel",
      composeService: "api",
      own: true,
    }),
    box("ops-panel-web-1", 2, {
      image: "registry.example.com/ops/web:3",
      composeStack: "ops-panel",
      composeService: "web",
      own: true,
    }),
    box("tools-worker-1", 3, { composeStack: "tools", composeService: "worker" }),
  ]
  const mocks = await mockBulkHost(page, { containers })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(containers.length)
  await expect(
    row(page, "ops-panel-web-1").getByRole("button", {
      name: /only the Just Dashboard containers/,
    }),
  ).toBeVisible()

  await page.getByRole("checkbox", { name: "Choose every container shown" }).click()
  await bar(page).getByRole("button", { name: "Stop 1 container", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("left out: ops-panel-api-1, ops-panel-web-1")
  await dialog.getByRole("button", { name: "Stop 1" }).click()
  await expect.poll(() => mocks.actions).toEqual(["tools-worker-1/stop"])
})

// How the backend starts its siblings beside itself: to update the
// dashboard, and to apply a change of its settings.
for (const [role, name, words] of [
  ["updater", "just-dashboard-updater", "updater"],
  ["reconfigure", "just-dashboard-reconfigure", "settings restart"],
]) {
  test(`the dashboard's ${words} is left out of the bulk verbs, and the bar says so`, async ({
    page,
  }) => {
    const containers = [
      box("web", 1),
      box(name, 2, {
        image: "just-dashboard-backend:latest",
        labels: { "com.just-dashboard.role": role },
      }),
    ]
    const mocks = await mockBulkHost(page, { containers })
    await page.goto("/docker/containers")
    await expect(rows(page)).toHaveCount(2)

    await page.getByRole("checkbox", { name: "Choose every container shown" }).click()
    await expect(bar(page)).toContainText(
      `The dashboard's ${words} is skipped by Restart, Stop and Remove`,
    )
    await bar(page).getByRole("button", { name: "Stop 1 container", exact: true }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText(`left out: ${name}`)
    await dialog.getByRole("button", { name: "Stop 1" }).click()
    await expect.poll(() => mocks.actions).toEqual(["web/stop"])
  })
}

// What the backend starts with Docker for its features, as it marks each one:
// by its label alone where the name is made from something of the operator's.
test("what the dashboard runs for its features is the dashboard's, and no bulk verb stops it", async ({
  page,
}) => {
  const containers = [
    box("web", 1),
    box("just-dashboard-caddy-1", 2, {
      image: "caddy:2-alpine",
      composeStack: "just-dashboard",
      composeService: "caddy",
    }),
    box("just-dashboard-ingress", 3, {
      image: "caddy:2-alpine",
      labels: { "com.just-dashboard.ingress": "true" },
    }),
    // By its name alone.
    box("just-dashboard-tailnet", 4, { image: "caddy:2-alpine" }),
    box("just-dashboard-cloudflared", 5, {
      image: "cloudflare/cloudflared:2026.9.0",
      labels: { "io.justdashboard.cloudflare-tunnel": "connector" },
    }),
    box("shop-db-pgbouncer", 6, {
      image: "edoburu/pgbouncer:v1.24.1-p1",
      labels: { "io.just-dashboard.database-pooler": "4" },
    }),
    // The operator's own, whatever it is called.
    box("ledger-pgbouncer", 7, { image: "edoburu/pgbouncer:v1.24.1-p1" }),
  ]
  const mocks = await mockBulkHost(page, { containers })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(containers.length)

  // Under the dashboard's owner, drawn as the dashboard.
  const ingress = row(page, "just-dashboard-ingress")
  await expect(ingress.locator("[data-slot=dashboard-mark]")).toBeVisible()
  await expect(row(page, "ledger-pgbouncer").locator("[data-slot=dashboard-mark]")).toHaveCount(0)
  await page.getByRole("radio", { name: "By project" }).click()
  const group = page.getByRole("rowgroup", { name: "Just Dashboard" })
  await expect(group).toContainText("5 of 5 containers running")
  // Its page is its project's, though the ingress is of no project.
  await expect(group.getByRole("link", { name: "Just Dashboard", exact: true })).toHaveAttribute(
    "href",
    "/docker/stacks/just-dashboard",
  )
  await expect(page.getByRole("rowgroup", { name: "Standalone" })).toContainText(
    "2 of 2 containers running",
  )
  await ingress.getByRole("button", { name: /only the Just Dashboard containers/i }).click()
  await expect(rows(page)).toHaveCount(5)
  await page.getByRole("button", { name: "Project: Just Dashboard" }).click()
  await page.getByRole("menuitemradio", { name: "Every project" }).click()
  await expect(rows(page)).toHaveCount(containers.length)

  await page.getByRole("checkbox", { name: "Choose every container shown" }).click()
  await expect(bar(page)).toContainText(
    "The dashboard's own container, its ingress, its tailnet gate and 2 more are skipped by Restart, Stop and Remove",
  )
  // Whole, beside the four verbs: cut, it named neither what nor by which.
  for (const width of [1280, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    const note = bar(page).getByText(/are skipped by/)
    await expect(note).toBeVisible()
    const cut = await note.evaluate(
      (el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight,
    )
    expect(cut, `the note is whole at ${width}px`).toBe(false)
    const box = (await bar(page).boundingBox())!
    const verbs = (await bar(page).getByRole("button").last().boundingBox())!
    expect(verbs.x + verbs.width).toBeLessThanOrEqual(box.x + box.width)
    expect(verbs.y, "the verbs stay beside it").toBeLessThan(box.y + box.height / 2)
  }
  await bar(page).getByRole("button", { name: "Stop 2 containers", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("left out: just-dashboard-caddy-1, just-dashboard-ingress")
  await dialog.getByRole("button", { name: "Stop 2" }).click()
  await expect.poll(() => [...mocks.actions].sort()).toEqual(["ledger-pgbouncer/stop", "web/stop"])

  // Its own row keeps its verbs, confirmed as any container's.
  await expect(dialog).toHaveCount(0)
  await ingress.getByRole("button", { name: "Restart", exact: true }).click()
  await expect(dialog).toContainText("just-dashboard-ingress will be stopped and started again")
  await dialog.getByRole("button", { name: "Restart", exact: true }).click()
  await expect.poll(() => mocks.actions.at(-1)).toBe("just-dashboard-ingress/restart")
})

test("a verb that reaches a deployment's containers names the deployment and points to its page", async ({
  page,
}) => {
  await mockBulkHost(page)
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)

  await choose(page, "jd-e110-r7").click()
  await choose(page, "shop-web").click()
  await bar(page).getByRole("button", { name: "Stop 2 containers", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("One of them runs a deployment: status-page.")
  await expect(dialog).toContainText("rather than stopped on purpose")
  await expect(dialog.getByRole("link", { name: "status-page" })).toHaveAttribute(
    "href",
    "/deploy/10",
  )
  await dialog.getByRole("button", { name: "Cancel" }).click()

  await bar(page).getByRole("button", { name: "Remove 2 containers", exact: true }).click()
  await expect(dialog).toContainText("nothing running until it is deployed again")
  await dialog.getByRole("button", { name: "Cancel" }).click()

  // Restart brings them back by itself, and says nothing of it.
  await bar(page).getByRole("button", { name: "Restart 2 containers", exact: true }).click()
  await expect(dialog).not.toContainText("runs a deployment")
})

test("staging and a preview are named by their project, and a fleet that failed is read again", async ({
  page,
}) => {
  test.setTimeout(60_000)
  const created = new Date().toISOString()
  const containers = [
    ...ALL,
    box("jd-e120-r3", 20, { labels: released(120, 3) }),
    // The runtime labels a preview's containers as a preview's.
    box("jd-e121-r1", 21, {
      labels: { ...released(121, 1), "io.just-dashboard.preview": "true" },
    }),
  ]
  await mockBulkHost(page, {
    containers,
    fleet: [502, 200],
    environments: {
      10: [
        { id: 110, name: "Production", slug: "production", kind: "production", createdAt: created },
        { id: 120, name: "Staging", slug: "staging", kind: "staging", createdAt: created },
      ],
    },
    previews: {
      11: [{ id: 5, providerRef: "12", number: 12, environmentId: 121, state: "open" }],
    },
  })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(containers.length)

  // The fleet failed on the way: the labels' environment, until it is asked again.
  await expect(row(page, "jd-e110-r7")).toContainText("Environment 110")
  await expect(row(page, "jd-e110-r7")).toContainText("status-page", { timeout: 20_000 })
  await expect(row(page, "jd-e120-r3")).toContainText("status-page · Staging")
  await expect(row(page, "jd-e121-r1")).toContainText("shop-stack · preview #12")
})

test("a project whose read failed on the way is asked again a minute later, and names its staging", async ({
  page,
}) => {
  await page.clock.install()
  const created = new Date().toISOString()
  const mocks = await mockBulkHost(page, {
    containers: [...ALL, box("jd-e120-r3", 20, { labels: released(120, 3) })],
    environments: {
      10: [
        { id: 110, name: "Production", slug: "production", kind: "production", createdAt: created },
        { id: 120, name: "Staging", slug: "staging", kind: "staging", createdAt: created },
      ],
    },
    environmentsFail: { 10: 1 },
  })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length + 1)
  // Every project asked, status-page's read a 502: no name yet.
  await expect.poll(() => mocks.lookups.length).toBe(showcaseFleet.length)
  await expect(row(page, "jd-e120-r3")).toContainText("Environment 120")
  const fleetReads = mocks.fleetReads.length
  await page.clock.runFor(60_000)
  await expect(row(page, "jd-e120-r3")).toContainText("status-page · Staging")
  expect(mocks.lookups.filter((each) => each.path === "10/environments")).toHaveLength(2)
  // The wake asked the project again, not the fleet: no id was new.
  expect(mocks.fleetReads.length).toBe(fleetReads)
})

test("a staging name is not drawn once the fleet answers without its project", async ({ page }) => {
  await page.clock.install()
  const created = new Date().toISOString()
  const projects = [...showcaseFleet]
  const containers = [...ALL, box("jd-e120-r3", 20, { labels: released(120, 3) })]
  const mocks = await mockBulkHost(page, {
    containers,
    projects,
    environments: {
      10: [
        { id: 110, name: "Production", slug: "production", kind: "production", createdAt: created },
        { id: 120, name: "Staging", slug: "staging", kind: "staging", createdAt: created },
      ],
    },
  })
  await page.goto("/docker/containers")
  await expect(row(page, "jd-e120-r3")).toContainText("status-page · Staging")

  // status-page is archived; a container nobody names comes up, and the
  // fleet is asked again.
  projects.splice(
    projects.findIndex((each) => each.id === 10),
    1,
  )
  await page.clock.runFor(11_000)
  mocks.send([...containers, box("jd-e999-r1", 21, { labels: released(999, 1) })])
  await expect(row(page, "jd-e110-r7")).toContainText("Environment 110")
  await expect(row(page, "jd-e120-r3")).toContainText("Environment 120")
})

test("below xl nothing is chosen: a choice made wider is let go of", async ({ page }) => {
  await mockBulkHost(page)
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)

  await choose(page, "shop-web").click()
  await expect(bar(page)).toBeVisible()
  await page.setViewportSize({ width: 1100, height: 900 })
  await expect(bar(page)).toHaveCount(0)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(choose(page, "shop-web")).not.toBeChecked()
  await expect(bar(page)).toHaveCount(0)
})

test("a server with one owner holds no room for List / By project once it is known", async ({
  page,
}) => {
  const solo = [box("solo-a", 1), box("solo-b", 2)]
  await mockBulkHost(page, { containers: solo })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(2)
  await expect(page.getByRole("radio", { name: "By project" })).toHaveCount(0)
  // Next time, before the list lands, the toggle is not drawn to go again.
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, () => {})
  await page.reload()
  await expect(page.locator("[data-slot=container-ghosts]")).toBeVisible()
  await expect(page.getByRole("radio", { name: "By project" })).toHaveCount(0)
})

test("By project, remembered at a desk, is the plain list on a phone", async ({ page }) => {
  await mockBulkHost(page)
  await page.goto("/docker/containers")
  await page.getByRole("radio", { name: "By project" }).click()
  // A wide group is a named rowgroup of the table; a narrow one is headed by
  // an h2 (its section is not named, so it is no landmark).
  const groups = page.locator("[data-slot=container-list] :is([role=rowgroup][aria-label], h2)")
  await expect(groups.first()).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator("[data-slot=container-list] [data-workspace-item]")).toHaveCount(
    ALL.length,
  )
  await expect(groups).toHaveCount(0)
  await expect(page.locator("[data-slot=container-list] h2")).toHaveCount(0)

  // Wider again, the remembered view is back.
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByRole("radio", { name: "By project" })).toBeChecked()
  await expect(groups.first()).toBeVisible()
})

test("a socket that fails before its first list is answered by a read over HTTP", async ({
  page,
}) => {
  await mockBulkHost(page, { socket: "error" })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)
  await expect(page.getByText("Reading the containers…")).toHaveCount(0)
})

test("a read that fails too is said in the list's place, with Try again, and nothing waits", async ({
  page,
}) => {
  const mocks = await mockBulkHost(page, { socket: "close", listing: [500] })
  await page.goto("/docker/containers")

  const failure = page.locator("[data-slot=error-state]")
  await expect(failure).toContainText("Could not read the containers")
  await expect(page.locator("[data-slot=container-list]")).toHaveCount(0)
  await expect(page.getByText("Reading the containers…")).toHaveCount(0)
  // Nor a List / By project for a list that is not coming.
  await expect(page.getByRole("radio", { name: "By project" })).toHaveCount(0)

  mocks.listing.splice(0, mocks.listing.length, 200)
  await failure.getByRole("button", { name: "Try again" }).click()
  await expect(rows(page)).toHaveCount(ALL.length)
  await expect(failure).toHaveCount(0)
})
