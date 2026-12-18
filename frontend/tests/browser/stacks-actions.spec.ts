import { expect, test, type Page } from "@playwright/test"
import { mockStacks } from "./stacks-fixture"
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
  await dialog.getByPlaceholder("Type the phrase above").fill("shop")
  await dialog.getByRole("button", { name: "Stop & remove" }).click()
  await expect(toasts(page).filter({ hasText: "Could not stop and remove shop" })).toBeVisible()
  await expect(toasts(page).filter({ hasText: "Could not down" })).toHaveCount(0)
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
