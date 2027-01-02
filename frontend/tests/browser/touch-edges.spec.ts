import { expect, test } from "@playwright/test"
import { mockKeys } from "./api-keys-fixture"
import { mockDatabases } from "./database-fixture"
import { mockDockerEngine } from "./docker-engine-fixture"
import { mockLensLogs, PG } from "./logs-lens-fixture"
import { openMaturity } from "./network-traffic-maturity-fixture"
import { mockRemoteDesktop, streamView, MAC, PAIRED } from "./remote-desktop-fixture"
import { json, mockProxy, mockShowcase } from "./proxy-fixtures"
import { modules as streamModules } from "./fixtures/proxy/streams"
import { expectPressBox, expectPressBoxes } from "./press-box"
import { risen } from "./risen"
import { mockLogins } from "./security-logins-fixture"
import { mockSystemUsers } from "./system-users-fixture"
import { mockStackDetail, STACK } from "./stack-detail-fixture"

test.use({ hasTouch: true, viewport: { width: 320, height: 640 } })

test("Security findings and the short SSH link keep their edges", async ({ page }) => {
  await mockLogins(page)
  await page.goto("/security")
  // A late verdict lands folded to keep the readings below it still.
  await expect(page.locator("[data-slot=overview-findings] [data-finding]").first()).toBeAttached()
  const summary = page.getByRole("button", { name: /^\d+ findings?\b/, expanded: false })
  if (await summary.isVisible()) await summary.tap()
  const title = page.getByRole("button", { name: /^A preview is reachable/ })
  await expectPressBox(title)
  const ssh = page.getByRole("link", { name: "SSH", exact: true })
  await ssh.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
  await expectPressBox(ssh)
})

test("system account findings keep their links clear of the next row", async ({ page }) => {
  await mockSystemUsers(page)
  await page.goto("/system-users")
  const actions = page.locator("[data-slot=account-findings]").getByRole("link")
  await expect(page.getByRole("link", { name: "Add a key" })).toBeVisible()
  await expectPressBoxes(actions)
  await page.goto("/system-users/defaults")
  // The form is drawn anew when the defaults land, and scrolling to a link of the
  // waiting one moves nothing.
  await expect(page.locator("[data-slot=skel]")).toContainText(".bashrc")
  const skel = page.getByRole("link", { name: "/etc/skel" })
  await skel.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
  await expectPressBox(skel)
})

test("Advanced stays easy to open with a phone on its side", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 })
  await mockShowcase(page)
  await page.goto("/proxy/tls")
  const advanced = page.getByRole("button", { name: /^Advanced/ })
  await expectPressBox(advanced)
  await advanced.tap()
  await expect(advanced).toHaveAttribute("aria-expanded", "true")
})

test("Back to the computers keeps its edges when the screen rotates", async ({ page }) => {
  await mockRemoteDesktop(page, { stream: streamView(PAIRED) })
  await page.goto(`/remote-desktop/${MAC}?mode=stream`)
  const back = page.getByRole("link", { name: "Back to the computers" })
  await expectPressBox(back)
  await page.setViewportSize({ width: 844, height: 390 })
  await expectPressBox(back)
  await back.tap()
  await expect(page).toHaveURL(/\/remote-desktop$/)
})

test("the listening port count can be tapped beside the heading", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 })
  await openMaturity(page, [])
  await page.goto("/network/connections")
  const ports = page.getByRole("link", { name: /^\d+ listening ports$/ })
  await ports.evaluate((link) => link.scrollIntoView({ block: "center" }))
  await expectPressBox(ports)
  await ports.tap()
  await expect(page).toHaveURL(/\/proxy\/ports\?q=$/)
})

test("the server reading opens its single listening port", async ({ page }) => {
  await openMaturity(page, [])
  await page.goto("/network/connections/198.51.100.23")
  const port = page.getByRole("link", { name: "What listens on port 443" })
  await expectPressBox(port)
  await port.tap()
  await expect(page).toHaveURL(/\/proxy\/ports\?q=:443$/)
})

test("a folded record leaves enough space to open its hidden lines", async ({ page }) => {
  await mockLensLogs(page)
  await page.goto(`/logs?source=${encodeURIComponent(PG)}`)
  const fold = page.getByRole("button", { name: "3 more lines" })
  await expect(fold).toBeVisible()
  await risen(page)
  // Scrolling back adds Jump to the end, which shortens the pane.
  await fold.evaluate((button) => button.scrollIntoView({ block: "center" }))
  await expectPressBox(fold)
  await fold.tap()
  await expect(page.getByRole("button", { name: "Fold the last 3" })).toBeVisible()
})

test("a short panel title leaves room to press its help button", async ({ page }) => {
  await mockDockerEngine(page)
  await page.goto("/docker")
  const name = "What is Container?"
  const help = page.getByRole("button", { name })
  await expectPressBox(help)
  await help.tap()
  await expect(page.getByRole("dialog", { name })).toBeVisible()
})

test("facts under the database name and reach keep the controls above them usable", async ({
  page,
}) => {
  await mockDatabases(page)
  await page.goto("/databases/1")
  await expectPressBox(page.getByRole("button", { name: "What “This server only” means" }))
  await page.goto("/databases/1/data")
  await expectPressBox(page.getByRole("button", { name: "Database: shop. Switch database" }))
})

test("API key filters stay clear of the list below them", async ({ page }) => {
  await mockKeys(page)
  await page.goto("/account/keys")
  await expect(page.locator("#keys [data-slot=choice-row]")).toHaveCount(4)
  const group = page.getByRole("group", { name: "Show", exact: true })
  const menu = group.getByRole("button")
  await expect(menu).toHaveAccessibleName("Filters")
  await expectPressBox(menu)
  await expectPressBox(page.getByRole("button", { name: /^Yours/ }))
  await menu.tap()
  const unused = page.getByRole("menuitemradio", { name: /^Never used/ })
  await expectPressBox(unused)
  await unused.tap()
  await expect(menu).toHaveAccessibleName("Never used")
  await expectPressBox(menu)
  const matches = page.locator("#keys [data-slot=choice-row]")
  await expect(matches).toHaveCount(1)
  await expect(matches).toContainText("backup-cron")
  await menu.tap()
  await expect(unused).toHaveAttribute("aria-checked", "true")
})

test("the missing module list stays reachable beside a narrow engine title", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/modules/**", (route) => json(route, streamModules))
  await page.goto("/proxy")
  const warning = page.getByRole("button", { name: "1 module missing" })
  await expectPressBox(warning)
  await warning.tap()
  await expect(page.getByRole("list", { name: "nginx modules" })).toBeVisible()
})

test("the stack status clears the top bar in landscape", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 })
  await mockStackDetail(page)
  await page.goto(`/docker/stacks/${STACK}`)
  const status = page.getByRole("button", { name: "1 service failing" })
  await expectPressBox(status)
  await status.tap()
  await expect(status).toHaveAttribute("aria-pressed", "true")
})
