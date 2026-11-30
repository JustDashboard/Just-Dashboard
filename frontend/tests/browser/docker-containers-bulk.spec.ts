import { expect, test, type Page } from "@playwright/test"
import { ALL } from "./docker-containers-fixture"
import { box, mockBulkHost, released } from "./docker-containers-bulk-fixture"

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
  await expect(row(page, "app-07")).toHaveAttribute("aria-selected", "true")
  await expect(page.locator('[role=row][aria-selected="true"]')).toHaveCount(1)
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

test("the palette reaches the verbs for what is chosen", async ({ page }) => {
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
    row(page, "jd-prod-caddy-1").getByRole("button", { name: /only the Just Dashboard stack/ }),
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
    box("jd-e121-r1", 21, { labels: released(121, 1) }),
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

test("By project, remembered at a desk, is the plain list on a phone", async ({ page }) => {
  await mockBulkHost(page)
  await page.goto("/docker/containers")
  await page.getByRole("radio", { name: "By project" }).click()
  const groups = page.locator(
    "[data-slot=container-list] [aria-label]:is(section, [role=rowgroup])",
  )
  await expect(groups.first()).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator("[data-slot=container-list] [data-workspace-item]")).toHaveCount(
    ALL.length,
  )
  await expect(groups).toHaveCount(0)
  await expect(page.locator("[data-slot=container-list] h3")).toHaveCount(0)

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

  mocks.listing.splice(0, mocks.listing.length, 200)
  await failure.getByRole("button", { name: "Try again" }).click()
  await expect(rows(page)).toHaveCount(ALL.length)
  await expect(failure).toHaveCount(0)
})
