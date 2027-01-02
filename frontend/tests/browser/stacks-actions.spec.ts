import { expect, test, type Page } from "@playwright/test"
import { mockStacks, STACKS } from "./stacks-fixture"
import {
  changedElsewhere,
  duringRefresh,
  holdRead,
  INTERNAL,
  json,
  leave,
  open as visit,
} from "./instant-fixture"
import { risen } from "./risen"

/**
 * What a compose command run from the Stacks list says, and what it lets the
 * reader do while it runs: the toasts and confirmations name a stack as its
 * row does, a compose run that exited badly says compose's last line rather
 * than the server's raw answer, and a stack mid-command takes no second one.
 * The host is `stacks-fixture`'s.
 */

const row = (page: Page, stack: string) =>
  page.locator(`[role=row][data-workspace-item="stack:${stack}"]`)
const bar = (page: Page) => page.getByRole("region", { name: "Chosen stacks" })
const toasts = (page: Page) => page.locator("[data-sonner-toast]")

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks")
  await expect(row(page, "shop")).toBeVisible({ timeout: 20_000 })
}

/** A compose run that exited badly, as the server answers it: 502 with compose's result. */
function exited(output: string) {
  return {
    status: 502,
    contentType: "application/json",
    body: JSON.stringify({ action: "restart", stack: "shop", exitCode: 1, output, duration: "1s" }),
  }
}

test("a deployment's stack is named by its project in its confirmation and its toast", async ({
  page,
}) => {
  const mocks = await mockStacks(page)
  await open(page)
  // The title is set at the press: wait for the fleet to have named the project.
  await expect(row(page, "jd-e111")).toContainText("shop-stack")

  await row(page, "jd-e111").getByRole("button", { name: "Stop", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("heading")).toHaveText("Stop shop-stack")
  // The project compose knows it by is said, as the row's own tooltip says it.
  await expect(dialog).toContainText("the compose project jd-e111")
  await dialog.getByRole("button", { name: "Stop", exact: true }).click()
  await expect.poll(() => mocks.actions).toEqual(["jd-e111/stop"])
  await expect(toasts(page).filter({ hasText: "shop-stack stopped" })).toBeVisible()
})

test("Stop and remove on a deployment's stack asks for the name compose knows it by", async ({
  page,
}) => {
  const mocks = await mockStacks(page)
  await open(page)

  await row(page, "jd-e111").getByRole("button", { name: "More actions for shop-stack" }).click()
  await page.getByRole("menuitem", { name: "Stop & remove stack" }).click()
  await page.getByRole("menu").waitFor({ state: "detached" })
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("heading")).toHaveText("Stop and remove shop-stack")
  await expect(dialog).toContainText("Type jd-e111 to confirm")
  await dialog.getByPlaceholder("Type the phrase above").fill("jd-e111")
  await dialog.getByRole("button", { name: "Stop & remove" }).click()
  await expect.poll(() => mocks.actions).toEqual(["jd-e111/down"])
  expect(mocks.phrases["jd-e111/down"]).toBe("jd-e111")
})

test("a compose run that exited badly says compose's last line, not the server's answer", async ({
  page,
}) => {
  await mockStacks(page)
  await page.route("**/api/v1/docker/stacks/shop/restart", (route) =>
    route.fulfill(exited(" Container shop-web-1  Restarting\nError response from daemon: boom\n")),
  )
  await open(page)

  await row(page, "shop").getByRole("button", { name: "Restart", exact: true }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Restart", exact: true }).click()
  const toast = toasts(page).filter({ hasText: "Could not restart shop" })
  await expect(toast).toBeVisible()
  await expect(toast).toContainText(
    "Compose exited with status 1: Error response from daemon: boom.",
  )
  await expect(toast).not.toContainText("exitCode")
})

test("a failed Stop and remove says what it could not do in words", async ({ page }) => {
  await mockStacks(page)
  await page.route("**/api/v1/docker/stacks/shop/down", (route) => route.fulfill(exited("")))
  await open(page)

  await row(page, "shop").getByRole("button", { name: "More actions for shop" }).click()
  await page.getByRole("menuitem", { name: "Stop & remove stack" }).click()
  await page.getByRole("menu").waitFor({ state: "detached" })
  const dialog = page.getByRole("dialog")
  const stacks = await holdRead(page, "/docker/stacks/", STACKS)
  await dialog.getByPlaceholder("Type the phrase above").fill("shop")
  await dialog.getByRole("button", { name: "Stop & remove" }).click()
  await expect(toasts(page).filter({ hasText: "Could not stop and remove shop" })).toBeVisible()
  await expect(toasts(page).filter({ hasText: "Could not down" })).toHaveCount(0)
  await expect(dialog).toContainText("Waiting for Docker")
  await expect(dialog.getByPlaceholder("Type the phrase above")).toHaveValue("shop")
  const retry = dialog.getByRole("button", { name: "Stop & remove" })
  await expect(retry).toBeDisabled()
  stacks()
  await expect(retry).toBeEnabled()
})

test("a filtered bulk command keeps the failed stack chosen across the replacement read", async ({
  page,
}) => {
  const mocks = await mockStacks(page, { failing: { monitoring: "Device busy" } })
  await open(page)
  await page.getByRole("button", { name: "Kind: every stack" }).click()
  await page.getByRole("menuitemradio", { name: /^Compose projects/ }).click()
  const failed = row(page, "monitoring")
  await failed.getByRole("checkbox").check()
  await row(page, "shop").getByRole("checkbox").check()
  await bar(page).getByRole("button", { name: "Stop 2 stacks" }).click()
  const dialog = page.getByRole("dialog")
  const stacks = await holdRead(page, "/docker/stacks/", STACKS)
  await dialog.getByRole("button", { name: "Stop 2" }).click()
  await expect(dialog).toBeHidden()
  expect(mocks.actions).toEqual(["shop/stop"])
  await expect(page.getByRole("button", { name: "Kind: Compose projects" })).toBeVisible()
  await expect(bar(page)).toContainText("1 stack chosen")
  await expect(failed.getByRole("checkbox")).toBeChecked()
  await expect(row(page, "shop").getByRole("checkbox")).not.toBeChecked()
  const deploy = bar(page).getByRole("button", { name: "Deploy 1 stack" })
  await expect(deploy).toBeDisabled()
  await expect(failed.getByRole("button", { name: "Deploy", exact: true })).toBeDisabled()
  stacks()
  await expect(deploy).toBeEnabled()
  await expect(failed.getByRole("checkbox")).toBeChecked()
  await expect(page.locator("[role=row][data-chosen]")).toHaveCount(1)
})

test("a remembered stack list delays its notice but holds commands immediately", async ({
  page,
}) => {
  await page.clock.install()
  await mockStacks(page)
  await open(page)
  const stop = row(page, "shop").getByRole("button", { name: "Stop", exact: true })
  await expect(stop).toBeEnabled()
  await leave(page)
  const release = await holdRead(page, "/docker/stacks/", STACKS)
  await page.clock.pauseAt(Date.now() + 2_000)
  await visit(page, "/docker/stacks")
  const notice = page.getByRole("status", {
    name: "Waiting for Docker to confirm the current stacks.",
  })
  const checkDelay = async () => {
    await expect(stop).toBeDisabled()
    await page.clock.runFor(499)
    await expect(notice).toHaveCount(0)
    await page.clock.runFor(1)
    await expect(notice).toBeVisible()
  }
  await checkDelay()
  release()
  await expect(stop).toBeEnabled()
  await expect(notice).toHaveCount(0)
  // A second read right after the first gets its own half second.
  await duringRefresh(page, "/docker/stacks/", checkDelay)
  await expect(stop).toBeEnabled()
  await expect(notice).toHaveCount(0)
})

test("the list explains why stack commands are disabled when jobs are unavailable", async ({
  page,
}) => {
  const mocks = await mockStacks(page)
  const jobs = "**/api/v1/jobs/"
  await page.route(jobs, (route) => json(route, INTERNAL, 503))
  await open(page)
  const shop = row(page, "shop")
  const stop = shop.getByRole("button", { name: "Stop", exact: true })
  const message = "Docker could not confirm running jobs."
  const notice = page.getByRole("status").filter({ hasText: message })
  await expect(notice).toBeVisible()
  await risen(page)
  const top = () => shop.evaluate((el) => el.getBoundingClientRect().top)
  const before = await top()
  await expect(stop).toBeDisabled()
  await expect(stop).toHaveAccessibleDescription(message)
  await shop.getByRole("button", { name: "More actions for shop" }).click()
  const remove = page.getByRole("menuitem", { name: "Stop & remove stack" })
  await expect(remove).toBeDisabled()
  await expect(remove).toHaveAttribute("aria-description", message)
  await page.keyboard.press("Escape")
  await page.unroute(jobs)
  await changedElsewhere(page, "/docker/stacks/shop/up")
  await expect(stop).toBeEnabled()
  await expect(notice).toBeHidden()
  expect(await top()).toBeCloseTo(before, 0)
  expect(mocks.actions).toEqual([])
})

test("a row command waits for running jobs even after the stacks have answered", async ({
  page,
}) => {
  const mocks = await mockStacks(page)
  await open(page)
  await row(page, "shop").getByRole("button", { name: "Stop", exact: true }).click()
  const dialog = page.getByRole("dialog")
  const stop = dialog.getByRole("button", { name: "Stop", exact: true })
  await expect(stop).toBeEnabled()
  const jobs = await holdRead(page, "/jobs/", [
    { id: "busy", kind: "docker.compose.shop.up", target: "shop", status: "running" },
  ])
  await changedElsewhere(page, "/docker/stacks/shop/up")
  await expect(dialog).toContainText("Waiting for Docker to confirm running jobs.")
  await expect(stop).toBeDisabled()
  jobs()
  await expect(dialog).toContainText("Running Compose")
  await expect(stop).toBeDisabled()
  expect(mocks.actions).toEqual([])
})

test("a replacement stack cannot inherit the original stack’s typed name or selection", async ({
  page,
}) => {
  const mocks = await mockStacks(page)
  await open(page)
  const shop = row(page, "shop")
  await shop.getByRole("checkbox").check()
  await shop.getByRole("button", { name: "More actions for shop" }).click()
  await page.getByRole("menuitem", { name: "Stop & remove stack" }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByPlaceholder("Type the phrase above").fill("shop")
  const remove = dialog.getByRole("button", { name: "Stop & remove" })
  await expect(remove).toBeEnabled()
  const stacks = await holdRead(
    page,
    "/docker/stacks/",
    STACKS.map((stack) =>
      stack.name === "shop"
        ? { ...stack, workingDir: "/srv/new-shop", configFiles: ["/srv/new-shop/compose.yaml"] }
        : stack,
    ),
  )
  await changedElsewhere(page, "/docker/stacks/shop/down")
  await expect(remove).toBeDisabled()
  stacks()
  await expect(dialog).toContainText("This stack is no longer available for this command.")
  await expect(remove).toBeDisabled()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(shop.getByRole("checkbox")).not.toBeChecked()
  expect(mocks.actions).toEqual([])
})

test("an open row confirmation cannot restart a stack that has stopped", async ({ page }) => {
  const mocks = await mockStacks(page)
  await open(page)
  await row(page, "shop").getByRole("button", { name: "Restart", exact: true }).click()
  const dialog = page.getByRole("dialog")
  const restart = dialog.getByRole("button", { name: "Restart", exact: true })
  await expect(restart).toBeEnabled()
  const stacks = await holdRead(
    page,
    "/docker/stacks/",
    STACKS.map((stack) =>
      stack.name === "shop" ? { ...stack, state: "stopped", running: 0 } : stack,
    ),
  )
  await changedElsewhere(page, "/docker/stacks/shop/stop")
  await expect(restart).toBeDisabled()
  stacks()
  await expect(dialog).toContainText("This stack is no longer available for this command.")
  await expect(restart).toBeDisabled()
  expect(mocks.actions).toEqual([])
})

test("an open bulk confirmation waits and only reaches stacks that can still run it", async ({
  page,
}) => {
  const mocks = await mockStacks(page)
  await open(page)
  for (const name of ["shop", "monitoring"]) await row(page, name).getByRole("checkbox").check()
  await bar(page).getByRole("button", { name: "Restart 2 stacks" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("button", { name: "Restart 2" })).toBeEnabled()
  const stacks = await holdRead(
    page,
    "/docker/stacks/",
    STACKS.map((stack) => (stack.name === "shop" ? { ...stack, managed: false } : stack)),
  )
  await changedElsewhere(page, "/docker/stacks/shop/down")
  await expect(dialog.getByRole("button", { name: /^Restart/ })).toBeDisabled()
  await expect(dialog).toContainText("Waiting for Docker")
  expect(mocks.actions).toEqual([])
  stacks()
  await expect(dialog).toContainText("monitoring")
  await expect(dialog).not.toContainText("shop")
  await dialog.getByRole("button", { name: "Restart 1" }).click()
  await expect(dialog).toBeHidden()
  expect(mocks.actions).toEqual(["monitoring/restart"])
})

test("a stack mid-command keeps its verbs in place and takes no second one", async ({ page }) => {
  const mocks = await mockStacks(page)
  let finish!: () => void
  const held = new Promise<void>((resolve) => (finish = resolve))
  await page.route("**/api/v1/docker/stacks/monitoring/up", async (route) => {
    await held
    await route.fallback()
  })
  await open(page)
  await risen(page)

  const monitoring = row(page, "monitoring")
  const before = await monitoring.boundingBox()
  await monitoring.getByRole("button", { name: "Deploy", exact: true }).click()
  await expect(monitoring).toContainText("Deploying…")
  for (const name of ["Deploy", "Restart", "Stop"]) {
    await expect(monitoring.getByRole("button", { name, exact: true })).toBeDisabled()
  }
  expect(await monitoring.boundingBox()).toEqual(before)
  await monitoring.getByRole("button", { name: "More actions for monitoring" }).click()
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitem", { name: "Pull & redeploy" })).toBeDisabled()
  await expect(menu.getByRole("menuitem", { name: "Stop & remove stack" })).toBeDisabled()
  // The ways in stay open.
  await expect(menu.getByRole("menuitem", { name: "Logs", exact: true })).toBeEnabled()
  await page.keyboard.press("Escape")
  await menu.waitFor({ state: "detached" })

  // A run over several stacks leaves it out, and keeps it chosen to try again.
  await monitoring.getByRole("checkbox").click()
  await row(page, "shop").getByRole("checkbox").click()
  await bar(page).getByRole("button", { name: "Restart 2 stacks" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Restart 2" }).click()
  const failed = toasts(page).filter({ hasText: "Could not restart monitoring" })
  await expect(failed).toBeVisible()
  await expect(failed).toContainText("still running the last command")
  expect(mocks.actions).toEqual(["shop/restart"])
  await expect(bar(page)).toContainText("1 stack chosen")
  await expect(monitoring.getByRole("checkbox")).toBeChecked()

  finish()
  await expect.poll(() => mocks.actions).toEqual(["shop/restart", "monitoring/up"])
  await expect(monitoring.getByRole("button", { name: "Restart", exact: true })).toBeEnabled()
})
