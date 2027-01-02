import { expectSettingsColumn } from "./detail-frame"
import { checkCredentialResult } from "./credential-result"
import { choosePageView, openPageViews } from "./page-views"
import { expect, test, type Locator, type Page, type Request } from "@playwright/test"
import { expectPressBox } from "./press-box"
import { risen } from "./risen"
import { expectTextFits } from "./text-fit"
import { defaults, mockSystemUsers, people, session } from "./system-users-fixture"
import { FRESH_MS } from "../../src/lib/answers"

test.use({ viewport: { width: 1440, height: 900 } })

const write = (page: Page, match: (request: Request) => boolean) =>
  page.waitForRequest((request) => request.method() !== "GET" && match(request))

const rowsIn = (page: Page, region: string) =>
  page.getByRole("region", { name: region }).locator("[data-slot='row']")

const passwordRow = (page: Page) => rowsIn(page, "Sign-in").first()

const keyRows = (page: Page) => rowsIn(page, "Sign-in").filter({ hasText: "SHA256:" })

/** The rows of a list of things to open: accounts, groups. */
const cards = (page: Page) => page.locator("[data-slot='choice-row']")

const saveBar = (page: Page) => page.getByRole("region", { name: "Save changes" })

async function open(page: Page, path: string) {
  await mockSystemUsers(page)
  await page.goto(path)
  await page.waitForLoadState("networkidle")
}

const pathIs = (path: string) => (url: URL) =>
  url.pathname.replace(/\/$/, "") === `/api/v1${path}`.replace(/\/$/, "")

/** Answers one read with something else; writes and every other route fall through. */
async function answer(page: Page, path: string, body: unknown, status = 200) {
  await page.route(pathIs(path), (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
      : route.fallback(),
  )
}

/** Holds one read until `release` is called, so the page can be measured while it waits. */
async function hold(page: Page, path: string) {
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(pathIs(path), async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await gate
    return route.fallback()
  })
  return () => release()
}

async function box(locator: Locator) {
  const found = await locator.boundingBox()
  expect(found).not.toBeNull()
  return found as { x: number; y: number; width: number; height: number }
}

/**
 * Every row the same height, and each the same distance under the one before
 * it. `slack` is for a hairlined list, whose last row has no rule under it.
 */
async function expectOneHeight(rows: Locator, slack = 0.75) {
  const count = await rows.count()
  expect(count).toBeGreaterThan(1)
  const boxes = []
  for (let index = 0; index < count; index += 1) boxes.push(await box(rows.nth(index)))
  const height = boxes[0].height
  const pitch = boxes[1].y - boxes[0].y
  for (const [index, row] of boxes.entries()) {
    expect(Math.abs(row.height - height), `row ${index} is another height`).toBeLessThan(slack)
    if (index > 0) {
      expect(
        Math.abs(row.y - boxes[index - 1].y - pitch),
        `row ${index} is not where the pitch puts it`,
      ).toBeLessThan(0.75)
    }
  }
}

const noSidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)

const readOnly = {
  ...session,
  capabilities: ["read"],
  user: { ...session.user, role: "readonly" },
}
const refused = { error: { code: "forbidden", message: "your role does not permit this" } }

test.describe("the list", () => {
  test("opens on its identity line and rows, not on tiles, a table or a picture", async ({
    page,
  }) => {
    await open(page, "/system-users")
    await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)
    await expect(page.locator("[data-slot='stat-tile']")).toHaveCount(0)
    await expect(page.getByRole("table")).toHaveCount(0)
    const line = page.locator("[data-slot='host-identity']")
    await expect(line).toHaveAttribute("data-layout", "project")
    await expect(line.locator("img[src*='ubuntu']")).toHaveCount(1)
    await expect(line).toContainText("4 can sign in")
    await expect(line.getByRole("link", { name: "New account" })).toHaveAttribute(
      "href",
      "/system-users/new",
    )
    await expect(page.getByRole("region", { name: "Who can be root" })).toHaveCount(0)
    await expect(page.locator("[data-slot='wire-flow']")).toHaveCount(0)
  })

  test("groups and defaults are the line's menu", async ({ page }) => {
    await open(page, "/system-users")
    await page.getByRole("button", { name: "Groups and defaults" }).click()
    await expect(page.getByRole("menuitem", { name: "Account defaults" })).toBeVisible()
    await page.getByRole("menuitem", { name: "Groups" }).click()
    await expect(page).toHaveURL(/\/system-users\/groups$/)
  })

  test("root is listed before the system switch is touched", async ({ page }) => {
    await open(page, "/system-users")
    const root = cards(page).first()
    await expect(root).toContainText("root")
    await expect(root).toContainText("uid 0")
    await expect(root).toContainText("Password")
    await expect(root).toContainText("Is root")
    await expect(root).toContainText("198.51.100.23")
    // It cannot be swept up in a selection.
    await expect(page.getByRole("checkbox", { name: "Select root" })).toHaveCount(0)
  })

  test("says what is wrong on this host, each with where to fix it", async ({ page }) => {
    await open(page, "/system-users")
    const findings = page.locator("[data-slot='account-findings']")
    await expect(findings).toContainText("mira signs in with no password")
    await expect(findings).toContainText("root signs in with a password")
    await expect(findings).toContainText("ubuntu can become root with no password")
    await expect(findings).toContainText("/etc/sudoers.d/90-cloud-init-users")
    await expect(findings).toContainText("ubuntu and zoro have no way in")
    await expect(findings.getByRole("link", { name: "Add a key" })).toHaveAttribute(
      "href",
      "/system-users/user/root",
    )
    await findings.getByRole("link", { name: "Add a key" }).click()
    await expect(page).toHaveURL(/\/system-users\/user\/root$/)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Add key" })).toBeVisible()
  })

  test("each row says how it reaches root, and the chip narrows to them", async ({ page }) => {
    await open(page, "/system-users")
    await expect(page.locator("[data-slot='host-identity']")).toContainText("5 reach root")
    await page.getByRole("button", { name: /Reach root/ }).click()
    await expect(cards(page)).toHaveCount(5)
    await expect(cards(page).first()).toContainText("Is root")
    await expect(cards(page).filter({ hasText: "uid 1000" })).toContainText("No password asked")
    await expect(cards(page).filter({ hasText: "uid 1001" })).toContainText(
      "Needs a password it lacks",
    )
  })

  test("the two `sudo` accounts read differently, because they are", async ({ page }) => {
    await open(page, "/system-users")
    const ubuntu = cards(page).filter({ hasText: "uid 1000" })
    await expect(ubuntu).toContainText("No way in")
    await expect(ubuntu).toContainText("No password asked")
    await expect(ubuntu.locator("img[src='/logos/lxd.svg']")).toHaveCount(1)
    const zoro = cards(page).filter({ hasText: "uid 1001" })
    await expect(zoro).toContainText("Needs a password it lacks")
  })

  test("daemons are a shelf of their own, drawn as their products", async ({ page }) => {
    await open(page, "/system-users")
    await expect(cards(page)).toHaveCount(7)
    await page.getByRole("button", { name: "System accounts" }).click()
    await expect(cards(page)).toHaveCount(15)
    const shelf = page.getByRole("list", { name: "System accounts" })
    await expect(shelf.locator("[data-slot='choice-row']")).toHaveCount(8)
    const postgres = cards(page).filter({ hasText: "postgres" })
    await expect(postgres.locator("img[src*='postgresql']")).toHaveCount(1)
    await expect(postgres).toContainText("No login")
    await expect(page.getByRole("checkbox", { name: "Select postgres" })).toHaveCount(0)
  })

  test("a row opens the account, and a selection acts on all of it", async ({ page }) => {
    await open(page, "/system-users")
    await page.getByRole("checkbox", { name: "Select zoro" }).click()
    // A press on the box is not a press on the row.
    await expect(page).toHaveURL(/\/system-users$/)
    await page.getByRole("checkbox", { name: "Select ubuntu" }).click()
    const bar = page.locator("[data-slot='bulk-bar']")
    await expect(bar).toContainText("2 selected")
    await bar.getByRole("button", { name: "Disable" }).click()
    const sent = write(page, (r) => r.url().includes("/system-accounts/bulk"))
    await page.getByRole("dialog").getByRole("button", { name: "Disable" }).click()
    const body = (await sent).postDataJSON()
    expect(body.action).toBe("disable")
    expect(body.endSessions).toBe(true)
    expect(body.usernames.sort()).toEqual(["ubuntu", "zoro"])

    await cards(page).filter({ hasText: "uid 1002" }).click()
    await expect(page).toHaveURL(/\/system-users\/user\/ion$/)
  })

  test("locking a selection sends one request however often it is pressed", async ({ page }) => {
    await open(page, "/system-users")
    let locks = 0
    await page.route(pathIs("/system-accounts/bulk"), async (route) => {
      locks += 1
      await new Promise((resolve) => setTimeout(resolve, 300))
      return route.fallback()
    })
    await page.getByRole("checkbox", { name: "Select zoro" }).click()
    const lock = page.locator("[data-slot='bulk-bar']").getByRole("button", {
      name: "Lock passwords",
    })
    await lock.click()
    await lock.click({ force: true }).catch(() => {})
    await expect(page.locator("[data-slot='bulk-bar']")).toHaveCount(0)
    expect(locks).toBe(1)
  })

  test("a row's menu goes to that account's views", async ({ page }) => {
    await open(page, "/system-users")
    await page.getByRole("button", { name: "More for ion", exact: true }).click()
    await expect(page.getByRole("menuitem", { name: "Terminal" })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: "Files" })).toBeVisible()
    await page.getByRole("menuitem", { name: "Settings" }).click()
    await expect(page).toHaveURL(/\/system-users\/user\/ion\?tab=settings$/)
    await expect(page.getByRole("tab", { name: "Settings" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
  })

  for (const width of [1280, 390]) {
    test(`every account is one height at ${width}, whatever it has`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await open(page, "/system-users")
      await expect(cards(page)).toHaveCount(7)
      await risen(page)
      // root has no full name and no box, ubuntu never signed in, alex is disabled.
      await expectOneHeight(page.getByRole("list", { name: "Accounts" }).locator("> li"))
      await page.getByRole("button", { name: "System accounts" }).click()
      await expect(cards(page)).toHaveCount(15)
      await risen(page)
      await expectOneHeight(page.getByRole("list", { name: "System accounts" }).locator("> li"))
    })
  }

  test("the page has its shape while it waits, and nothing moves when the read lands", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    // Once through, so the page knows how tall its findings were.
    await open(page, "/system-users")
    await expect(cards(page)).toHaveCount(7)

    const release = await hold(page, "/system-users/")
    await page.goto("/system-users")
    const line = page.locator("[data-slot='host-identity']")
    const waiting = page.locator("[data-slot='choice-list-skeleton'] > li").first()
    await expect(waiting).toBeVisible()
    await risen(page)
    const before = {
      line: await box(line),
      row: await box(waiting),
    }
    release()
    await expect(cards(page)).toHaveCount(7)
    await risen(page)
    const after = {
      line: await box(line),
      row: await box(cards(page).first()),
    }
    expect(after.line.y).toBeCloseTo(before.line.y, 0)
    expect(after.line.height).toBeCloseTo(before.line.height, 0)
    expect(Math.abs(after.row.y - before.row.y)).toBeLessThan(2)
    expect(Math.abs(after.row.height - before.row.height)).toBeLessThan(2)
  })

  test("a read that failed can be asked for again", async ({ page }) => {
    await mockSystemUsers(page)
    let failing = true
    await page.route(pathIs("/system-users/"), (route) =>
      failing
        ? route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "internal", message: "internal error" } }),
          })
        : route.fallback(),
    )
    await page.goto("/system-users")
    await expect(page.locator("[data-slot='error-state']")).toBeVisible()
    await expect(page.locator("[data-slot='host-identity']")).toContainText("Not read")
    failing = false
    await page.getByRole("button", { name: "Try again" }).click()
    await expect(cards(page)).toHaveCount(7)
  })

  test("nothing matching says so, with the way back to everyone", async ({ page }) => {
    await open(page, "/system-users")
    await page.getByRole("button", { name: /Disabled/ }).click()
    await expect(cards(page)).toHaveCount(1)
    await page.getByRole("button", { name: "System accounts" }).click()
    await expect(cards(page)).toHaveCount(1)
    await page.getByRole("button", { name: /Can sign in/ }).click()
    await page.getByRole("button", { name: "System accounts" }).click()
    await expect(cards(page)).toHaveCount(4)
  })
})

test.describe("an account", () => {
  test("the rail keeps System users lit inside it", async ({ page }) => {
    await open(page, "/system-users/user/ion")
    await expect(page.getByRole("link", { name: "System users" }).first()).toHaveAttribute(
      "data-active",
      "true",
    )
  })

  test("opens on its line: a terminal as the command, the rest in the menu", async ({ page }) => {
    await open(page, "/system-users/user/ion")
    const line = page.locator("[data-slot='host-identity']")
    await expect(line).toHaveAttribute("data-layout", "project")
    await expect(line).toContainText("Can sign in")
    await expect(line).toContainText("uid 1002")
    await line.getByRole("button", { name: "Terminal" }).click()
    await expect(page).toHaveURL(/\/terminal\?as=ion$/)
    await page.goBack()
    await page.getByRole("button", { name: "More for ion", exact: true }).click()
    for (const name of ["Files", "Disable", "End sessions", "Delete"]) {
      await expect(page.getByRole("menuitem", { name, exact: true })).toBeVisible()
    }
    await page.getByRole("menuitem", { name: "Files" }).click()
    await expect(page).toHaveURL(/\/files\?path=%2Fhome%2Fion$/)
  })

  test("its views are in the address", async ({ page }) => {
    await open(page, "/system-users/user/ion")
    await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await page.getByRole("tab", { name: "Settings" }).click()
    await expect(page).toHaveURL(/\/system-users\/user\/ion\?tab=settings$/)
    await expect(page.locator("[data-slot='account-settings']")).toBeVisible()
    await page.reload()
    await expect(page.getByRole("tab", { name: "Settings" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await page.getByRole("tab", { name: "History" }).click()
    await expect(page).toHaveURL(/\?tab=history$/)
    await page.getByRole("tab", { name: "Overview" }).click()
    await expect(page).toHaveURL(/\/system-users\/user\/ion$/)
  })

  test("Settings stays on the selected account with the list one step back", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, "/system-users/user/ion?tab=settings")
    const rail = page.locator("[data-slot='account-rail']")
    await expect(page.getByLabel("Full name")).toBeVisible()
    await expect(rail).toHaveCount(0)
    await expect(page.getByRole("button", { name: /^(Previous|Next) account$/ })).toHaveCount(0)
    await page.keyboard.press("Alt+ArrowDown")
    await expect(page).toHaveURL("/system-users/user/ion?tab=settings")
    await page.getByRole("main").getByRole("link", { name: "System users", exact: true }).click()
    await expect(page).toHaveURL("/system-users")
  })

  test("an account opens without requesting the other accounts", async ({ page }) => {
    const inventory: string[] = []
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/v1/system-users/") inventory.push(request.url())
    })
    await open(page, "/system-users/user/ion")
    await expect(page.locator("[data-slot=host-identity]")).toContainText("ion")
    expect(inventory).toEqual([])
  })

  test("a bare `!` offers a password, never an Unlock that cannot work", async ({ page }) => {
    await open(page, "/system-users/user/ubuntu")
    const row = passwordRow(page)
    await expect(row).toContainText("None")
    await expect(row.getByRole("button", { name: "Set password" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Unlock" })).toHaveCount(0)
  })

  test("a password behind a `!` can really be unlocked", async ({ page }) => {
    await open(page, "/system-users/user/alex")
    const row = passwordRow(page)
    await expect(row).toContainText("Locked")
    const sent = write(page, (r) => r.url().endsWith("/system-users/alex"))
    await row.getByRole("button", { name: "Unlock" }).click()
    expect((await sent).postDataJSON()).toEqual({ locked: false })
  })

  test("setting a password sends it once and shows what it sent", async ({ page }) => {
    await open(page, "/system-users/user/zoro")
    await page.getByRole("button", { name: "Set password" }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByLabel("Password", { exact: true }).fill("correct horse battery")
    const sent = write(page, (r) => r.url().endsWith("/zoro/password"))
    await dialog.getByRole("button", { name: "Set password" }).click()
    expect((await sent).postDataJSON()).toEqual({
      password: "correct horse battery",
      mustChange: false,
    })
  })

  test("keys are drawn as where they live, with what limits them and when they were used", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, "/system-users/user/ion")
    const keys = keyRows(page)
    await expect(keys).toHaveCount(4)
    const github = keys.filter({ hasText: "ion-dev" })
    await expect(github.locator("img[src='/logos/github.svg']")).toHaveCount(1)
    await expect(github).toContainText("100.101.4.12")
    await expect(keys.filter({ hasText: "ion@macbook" })).toContainText("Only from 100.64.0.0/10")
    const actions = keys.filter({ hasText: "github-actions" })
    await expect(actions).toContainText("No forwarding")
    await expect(actions).toContainText("One command")
    await expect(actions).toContainText("Expires 2027-01-01")
    const weak = keys.filter({ hasText: "old laptop" })
    await expect(weak).toContainText("Weak")
    await expect(weak).toContainText("too short to be safe")
  })

  for (const width of [1440, 390]) {
    test(`a key is one line at ${width}, whatever limits it`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await open(page, "/system-users/user/ion")
      await expect(keyRows(page)).toHaveCount(4)
      await risen(page)
      // One has three restrictions, one is weak, one has nothing to say.
      await expectOneHeight(rowsIn(page, "Sign-in"), 1.25)
      await expect(keyRows(page).filter({ hasText: "github-actions" })).toContainText(
        "Expires 2027-01-01",
      )
    })
  }

  for (const touch of [false, true]) {
    test.describe(touch ? "SSH key details on a phone" : "SSH key details with a keyboard", () => {
      test.use({ viewport: { width: touch ? 390 : 1440, height: 900 }, hasTouch: touch })

      test("the name reveals full restrictions, and only Revoke asks for confirmation", async ({
        page,
      }) => {
        const writes: string[] = []
        page.on("request", (request) => {
          if (request.method() !== "GET" && request.url().includes("/system-users/deploy/keys"))
            writes.push(request.method())
        })
        await open(page, "/system-users/user/deploy")
        const row = keyRows(page)
        const trigger = row.getByRole("button", { name: "github-actions", exact: true })
        const before = await box(row)
        if (touch) await trigger.tap()
        else await trigger.press("Enter")
        const details = page.getByRole("dialog", { name: "SSH key details for github-actions" })
        await expect(details).toContainText("SHA256:Hg5TyU7iO9pL1kJ3hG5fD7sA9qW1eR3tY5uI7oP9aS1")
        await expect(details).toContainText("Only from 140.82.112.0/20")
        await expect(details).toContainText("No forwarding")
        await expect(details.getByRole("button")).toHaveCount(0)
        await expect(page.getByRole("menu")).toHaveCount(0)
        expect(await details.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
        expect((await box(row)).height).toBe(before.height)
        await page.keyboard.press("Escape")
        await expect(details).toHaveCount(0)
        await expect(trigger).toBeFocused()
        await row.getByRole("button", { name: "More for github-actions" }).click()
        await page.getByRole("menuitem", { name: "Revoke" }).click()
        await expect(page.getByRole("dialog")).toContainText("Revoke SSH key")
        await expect(page.getByRole("dialog")).toContainText(
          "SHA256:Hg5TyU7iO9pL1kJ3hG5fD7sA9qW1eR3tY5uI7oP9aS1",
        )
        expect(writes).toEqual([])
      })
    })
  }

  test("a key's label and restrictions say whose key it is and are not lost to Escape", async ({
    page,
  }) => {
    await open(page, "/system-users/user/deploy")
    const more = keyRows(page).getByRole("button", { name: "More for github-actions" })
    const show = async () => {
      await more.click()
      await page.getByRole("menuitem", { name: "Label and restrictions" }).click()
    }
    await show()
    const dialog = page.getByRole("dialog", { name: "Label and restrictions" })
    // One key can open several accounts, so its label alone does not say which this is.
    await expect(dialog.getByText("github-actions · deploy", { exact: true })).toBeVisible()
    await expect(
      dialog.getByText("SHA256:Hg5TyU7iO9pL1kJ3hG5fD7sA9qW1eR3tY5uI7oP9aS1", { exact: true }),
    ).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)

    await show()
    const label = dialog.getByLabel("Label", { exact: true })
    await label.fill("release pipeline")
    await page.keyboard.press("Escape")
    await expect(dialog.getByText("Close and lose what you entered?")).toBeVisible()
    await dialog.getByRole("button", { name: "Keep editing" }).click()
    await expect(label).toHaveValue("release pipeline")
    await page.keyboard.press("Escape")
    await dialog.getByRole("button", { name: "Discard" }).click()
    await expect(dialog).toHaveCount(0)
    await expect(more).toBeFocused()

    // A key pasted for a new entry is asked about in the same words.
    await page.getByRole("button", { name: "Add key" }).click()
    const adding = page.getByRole("dialog", { name: "Add a key to deploy" })
    await adding.getByRole("textbox", { name: "Label" }).fill("laptop")
    await page.keyboard.press("Escape")
    await expect(adding.getByText("Close and lose what you entered?")).toBeVisible()
    await adding.getByRole("button", { name: "Discard" }).click()
    await expect(adding).toHaveCount(0)
  })

  test("giving a key names its fingerprint and retries only the refused accounts", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 790 })
    await open(page, "/system-users/user/deploy")
    const fingerprint = "SHA256:Hg5TyU7iO9pL1kJ3hG5fD7sA9qW1eR3tY5uI7oP9aS1"
    const sent: unknown[] = []
    await page.route(pathIs("/system-users/deploy/keys/copy"), (route) => {
      sent.push(route.request().postDataJSON())
      return route.fulfill({
        json: {
          results: sent.length === 1 ? { root: "Root refused this key", ion: "" } : { root: "" },
        },
      })
    })
    const more = keyRows(page).getByRole("button", { name: "More for github-actions" })
    const show = async () => {
      await more.click()
      await page.getByRole("menuitem", { name: "Give to other accounts" }).click()
    }
    await show()
    const dialog = page.getByRole("dialog", { name: "Give this key to other accounts" })
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused()
    await page.keyboard.press("Space")
    await expect(dialog).toHaveCount(0)
    await expect(more).toBeFocused()
    expect(sent).toEqual([])

    await show()
    await expect(dialog).toContainText("github-actions")
    await expectTextFits(dialog.getByText(fingerprint, { exact: true }))
    const root = dialog.getByRole("switch", { name: "root", exact: true })
    const ion = dialog.getByRole("switch", { name: "ion", exact: true })
    const give = dialog.getByRole("button", { name: "Give key" })
    await expect(give).toBeDisabled()
    await expect(root).not.toBeChecked()
    await root.click()
    await ion.click()
    await give.click()
    await expect(dialog.getByRole("alert")).toContainText("Root refused this key")
    await expect(dialog).toContainText("Already given to ion.")
    await expect(ion).toBeDisabled()
    await expect(root).toBeChecked()
    await give.click()
    await expect(dialog).toHaveCount(0)
    expect(sent).toEqual([
      { fingerprint, to: ["root", "ion"] },
      { fingerprint, to: ["root"] },
    ])
  })

  test("a key in another file can be inspected without offering a change", async ({ page }) => {
    await mockSystemUsers(page)
    const file = "/etc/ssh/keys/ion"
    await answer(page, "/system-users/ion/keys", {
      path: "/home/ion/.ssh/authorized_keys",
      keys: [
        {
          line: 1,
          file,
          type: "ssh-ed25519",
          raw: "",
          comment: "",
          fingerprint: "SHA256:fixture",
          options: 'command="/usr/local/bin/deploy",no-pty',
        },
      ],
    })
    await page.goto("/system-users/user/ion")
    const row = keyRows(page)
    await row.getByRole("button", { name: "No label" }).click()
    const details = page.getByRole("dialog", { name: "SSH key details for No label" })
    await expect(details).toContainText(file)
    await expect(details).toContainText("Only runs /usr/local/bin/deploy")
    await expect(details).toContainText("no-pty")
    await page.keyboard.press("Escape")
    await row.getByRole("button", { name: "More for this key" }).click()
    await expect(page.getByRole("menuitem", { name: "Copy public key" })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: "Label and restrictions" })).toHaveCount(0)
    await expect(page.getByRole("menuitem", { name: "Revoke" })).toHaveCount(0)
  })

  test("a generated private key is shown once and then is gone", async ({ page }) => {
    await open(page, "/system-users/user/ion")
    await page.getByRole("button", { name: "Add key" }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByRole("radio", { name: "Generate" }).click()
    await dialog.getByRole("button", { name: "Generate" }).click()
    const shown = page.locator("[data-slot='private-key-shown']")
    await expect(shown).toContainText("only time it is shown")
    await expect(shown.getByRole("textbox")).toHaveValue(/BEGIN OPENSSH PRIVATE KEY/)
    await checkCredentialResult(dialog, "private key", "b3BlbnNzaC1rZXk")
    const download = page.waitForEvent("download")
    await shown.getByRole("button", { name: "Download" }).click()
    expect((await download).suggestedFilename()).toBe("ion_ed25519")
    await page.getByRole("button", { name: "I have saved it" }).click()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Add key" })).toBeFocused()
  })

  test("Back and rotation keep the only copy of a key available on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await open(page, "/system-users/user/ion")
    await page.evaluate(() => history.pushState(null, "", location.href))
    await page.getByRole("button", { name: "Add key" }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByRole("radio", { name: "Generate" }).click()
    await dialog.getByRole("button", { name: "Generate" }).click()
    const result = dialog.getByRole("textbox", { name: "Private key" })
    await expect(result).toBeVisible()
    await page.evaluate(() => history.back())
    const stay = dialog.getByRole("button", { name: "Go back" })
    await expect(stay).toBeFocused()
    await page.setViewportSize({ width: 844, height: 390 })
    await stay.click()
    await expect(result).toHaveValue(/BEGIN OPENSSH PRIVATE KEY/)
    await dialog.getByRole("button", { name: "I have saved it" }).click()
    await expect(result).toHaveCount(0)
  })

  test("github import asks only for a username, under GitHub's mark", async ({ page }) => {
    await open(page, "/system-users/user/ion")
    await page.getByRole("button", { name: "Add key" }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog.locator("img[src='/logos/github.svg']")).toHaveCount(1)
    await dialog.getByRole("radio", { name: "GitHub" }).click()
    await dialog.getByLabel("GitHub username").fill("octocat")
    const sent = write(page, (r) => r.url().endsWith("/ion/keys/import"))
    await dialog.getByRole("button", { name: "Import" }).click()
    expect((await sent).postDataJSON()).toEqual({ githubUser: "octocat" })
  })

  test("Escape clears a group filter before it dismisses unsaved choices", async ({ page }) => {
    await open(page, "/system-users/user/ion")
    await page
      .getByRole("region", { name: "Groups", exact: true })
      .getByRole("button", { name: "Edit" })
      .click()
    const dialog = page.getByRole("dialog", { name: "Groups for ion" })
    const filter = dialog.getByRole("textbox", { name: "Find a group" })
    const docker = dialog.getByRole("switch", { name: "docker" })
    await expect(docker).toBeChecked()
    await docker.click()
    await filter.fill("sudo")
    await expect(docker).toHaveCount(0)
    // Dismissing an input method's candidate list leaves the draft and the dialog alone.
    await filter.dispatchEvent("keydown", { key: "Escape", isComposing: true })
    await expect(filter).toHaveValue("sudo")
    await filter.press("Escape")
    await expect(filter).toHaveValue("")
    await expect(filter).toBeFocused()
    await expect(docker).toBeVisible()
    await expect(docker).not.toBeChecked()

    await filter.fill("adm")
    await dialog.getByRole("button", { name: "Clear the group filter" }).click()
    await expect(filter).toHaveValue("")
    await expect(filter).toBeFocused()
    await filter.press("Escape")
    await expect(dialog).toHaveCount(0)
  })

  test("root access names the file each rule is in, and what removes it", async ({ page }) => {
    await open(page, "/system-users/user/ubuntu")
    const routes = rowsIn(page, "Root access")
    const cloud = routes.filter({ hasText: "90-cloud-init-users" })
    await expect(cloud).toContainText("no password asked")
    await expect(cloud.getByRole("button", { name: "Remove" })).toBeVisible()
    const group = routes.filter({ hasText: "/etc/sudoers" }).filter({ hasText: "Through sudo" })
    await expect(group).toContainText("has no password")
    await expect(group.getByRole("button", { name: "Leave group" })).toBeVisible()
    await expect(
      routes.filter({ hasText: "lxd" }).locator("img[src='/logos/lxd.svg']"),
    ).toHaveCount(1)
  })

  for (const width of [360, 1440]) {
    test.describe(`Root access at ${width}px`, () => {
      test.use({ viewport: { width, height: 800 }, hasTouch: width === 360 })

      test("a route explains the full risk or file without changing access", async ({ page }) => {
        const writes: string[] = []
        page.on("request", (request) => {
          if (request.method() !== "GET" && request.url().includes("/system-users/ubuntu"))
            writes.push(request.method())
        })
        await open(page, "/system-users/user/ubuntu")
        const rows = rowsIn(page, "Root access")
        for (const [name, detail] of [
          ["Through lxd", "Root by another name: can mount the host's files into a container"],
          ["Anything as root, no password asked", "/etc/sudoers.d/90-cloud-init-users"],
        ]) {
          const row = rows.filter({ hasText: name })
          const trigger = row.getByRole("button", { name, exact: true })
          await expect(trigger).toBeVisible()
          const before = await box(row)
          if (width === 360) await trigger.tap()
          else await trigger.press("Enter")
          const panel = page.getByRole("dialog", { name, exact: true })
          await expect(panel).toContainText(detail)
          await expect(panel.getByRole("button")).toHaveCount(0)
          expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
          expect(await noSidewaysScroll(page)).toBe(false)
          expect((await box(row)).height).toBe(before.height)
          await page.keyboard.press("Escape")
          await expect(panel).toHaveCount(0)
        }
        await rows
          .filter({ hasText: "Through lxd" })
          .getByRole("button", { name: "Leave group" })
          .click()
        await expect(page.getByRole("dialog")).toContainText("Take ubuntu out of lxd")
        expect(writes).toEqual([])
      })
    })
  }

  test("the account's own sudo rule is one segmented choice", async ({ page }) => {
    await open(page, "/system-users/user/zoro")
    const writes: Request[] = []
    page.on("request", (request) => {
      if (request.method() !== "GET" && request.url().endsWith("/zoro/sudo")) writes.push(request)
    })
    const noPassword = page.getByRole("radio", { name: "No password" })
    await page.getByRole("radio", { name: "Asks for password" }).press("ArrowRight")
    await expect(noPassword).toBeFocused()
    await expect(noPassword).toHaveAttribute("aria-checked", "false")
    expect(writes).toEqual([])
    const sent = write(page, (r) => r.url().endsWith("/zoro/sudo"))
    await noPassword.press("Space")
    expect((await sent).postDataJSON()).toEqual({ level: "nopassword", commands: [] })
    expect(writes).toHaveLength(1)
  })

  test("a removed command-limited rule cannot turn into unrestricted passwordless sudo", async ({
    page,
  }) => {
    const path = "/system-users/zoro/sudo"
    await mockSystemUsers(page)
    await answer(page, path, {
      rules: [{ id: "limited", managed: true }],
      managed: { level: "password", commands: ["/usr/bin/true"] },
    })
    await page.goto("/system-users/user/zoro")
    const root = page.getByRole("region", { name: "Root access" })
    const grant = root.getByRole("radio", { name: "No password" })
    await expect(root.getByRole("radio", { name: "Asks for password" })).toBeChecked()
    const writes: Request[] = []
    page.on("request", (r) => {
      if (r.method() === "PUT" && r.url().endsWith(path)) writes.push(r)
    })
    await answer(page, path, { rules: [], managed: { level: "none", commands: [] } })
    const release = await hold(page, path)
    await grant.click()
    await expect(grant).toBeDisabled()
    expect(writes).toHaveLength(0)
    release()
    await expect(root.getByRole("radio", { name: "None", exact: true })).toBeChecked()
    await expect(root).toContainText("Either password choice now grants every command")
    await expect(grant).toBeDisabled()
    await root.getByRole("button", { name: "I have read it" }).click()
    await expect(grant).toBeEnabled()
    expect(writes).toHaveLength(0)
  })

  test("editing sudo commands cannot restore a changed grant or bypass a failed read", async ({
    page,
  }) => {
    const path = "/system-users/deploy/sudo"
    await open(page, "/system-users/user/deploy")
    const root = page.getByRole("region", { name: "Root access" })
    await root.getByRole("button", { name: /Only these commands/ }).click()
    const commands = root.getByRole("textbox")
    const save = root.getByRole("button", { name: "Save", exact: true })
    const writes: Request[] = []
    page.on("request", (r) => {
      if (r.method() === "PUT" && r.url().endsWith(path)) writes.push(r)
    })
    await commands.fill("/usr/bin/true")
    await answer(
      page,
      path,
      { error: { code: "internal", message: "Cannot read this rule." } },
      500,
    )
    await save.click()
    await expect(page.getByText("Cannot read this rule.")).toBeVisible()
    await expect(commands).toHaveValue("/usr/bin/true")
    expect(writes).toHaveLength(0)

    await answer(page, path, {
      rules: [{ id: "changed", managed: true }],
      managed: { level: "password", commands: ["/usr/bin/false"] },
    })
    await save.click()
    await expect(root.getByRole("radio", { name: "Asks for password" })).toBeChecked()
    await expect(root).toContainText("It now allows /usr/bin/false")
    await expect(commands).toHaveValue("/usr/bin/true")
    await expect(save).toBeDisabled()
    expect(writes).toHaveLength(0)
    await root.getByRole("button", { name: "I have read it" }).click()
    await expect(save).toBeDisabled()
    await root.getByRole("button", { name: "Use current commands" }).click()
    await expect(commands).toHaveValue("/usr/bin/false")
    await commands.fill("/usr/bin/uptime")
    await save.click()
    await expect
      .poll(() => writes.map((r) => r.postDataJSON()))
      .toEqual([{ level: "password", commands: ["/usr/bin/uptime"] }])
  })

  test("a daemon's account is read-only until asked, and then says so to the server", async ({
    page,
  }) => {
    await open(page, "/system-users/user/postgres")
    // It has no shell, so its files are the command; nothing else is offered.
    const line = page.locator("[data-slot='host-identity']")
    await expect(line.getByRole("button", { name: "Files" })).toBeVisible()
    await expect(page.getByRole("button", { name: "More for postgres", exact: true })).toHaveCount(
      0,
    )
    await expect(page.getByRole("button", { name: "Add key" })).toHaveCount(0)
    await choosePageView(page, "Settings")
    await expect(page.getByLabel("Full name")).toBeDisabled()
    await expect(page.getByLabel("Password lasts")).toBeDisabled()

    await page.getByRole("button", { name: "Allow changes" }).click()
    await expect(page.getByLabel("Full name")).toBeEnabled()
    await page.getByRole("button", { name: "More for postgres", exact: true }).click()
    await page.getByRole("menuitem", { name: "Disable" }).click()
    const sent = write(page, (r) => r.url().includes("/system-users/postgres?"))
    await page.getByRole("dialog").getByRole("button", { name: "Disable" }).click()
    const request = await sent
    expect(new URL(request.url()).searchParams.get("allowSystem")).toBe("true")
    expect(request.postDataJSON()).toEqual({ disabled: true, endSessions: true })
  })

  test("root has no way to be deleted, disabled or locked from here", async ({ page }) => {
    await open(page, "/system-users/user/root")
    await page.getByRole("button", { name: "More for root", exact: true }).click()
    await expect(page.getByRole("menuitem", { name: "Files" })).toBeVisible()
    for (const name of ["Disable", "End sessions", "Delete"]) {
      await expect(page.getByRole("menuitem", { name, exact: true })).toHaveCount(0)
    }
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "More for the password" }).click()
    await expect(page.getByRole("menuitem", { name: "Lock", exact: true })).toHaveCount(0)
  })

  test("the history is one line of time, narrowed by what happened", async ({ page }) => {
    await open(page, "/system-users/user/ion?tab=history")
    const rows = page.locator("[data-slot='history-row']")
    await expect(rows).toHaveCount(9)
    await expectOneHeight(rows, 1.25)
    await page.getByRole("button", { name: /Refused/ }).click()
    await expect(rows).toHaveCount(1)
    await expect(rows.first()).toContainText("185.220.101.4")
    await page.getByRole("button", { name: /sudo/ }).click()
    await expect(rows).toHaveCount(3)
    await expect(rows.filter({ hasText: "3 incorrect password attempts" })).toHaveCount(1)
  })

  test("an account with nothing on record is drawn as itself, with one sentence", async ({
    page,
  }) => {
    await open(page, "/system-users/user/mira?tab=history")
    const empty = page.locator("[data-slot='empty-state']")
    await expect(empty).toContainText("Nothing on record for mira")
    await expect(empty.locator("[data-slot='initials-mark']")).toHaveCount(1)
    await expect(page.locator("[data-slot='history-row']")).toHaveCount(0)
  })

  test("sessions can be ended one at a time", async ({ page }) => {
    await open(page, "/system-users/user/ion")
    const row = rowsIn(page, "Right now").filter({ hasText: "pts/1" })
    await row.getByRole("button", { name: "End" }).click()
    const sent = write(page, (r) => r.url().includes("/ion/sessions"))
    await page.getByRole("dialog").getByRole("button", { name: "End" }).click()
    expect(new URL((await sent).url()).searchParams.get("pid")).toBe("41220")
  })

  test("a sign-in whose leader has gone is ended by logind's id; one with neither has no End", async ({
    page,
  }) => {
    await mockSystemUsers(page)
    const base = { user: "ion", from: "198.51.100.23", isSsh: true }
    await answer(page, "/system-users/ion/activity", {
      sessions: [
        { ...base, tty: "pts/7", id: "7" },
        { ...base, tty: "pts/8" },
      ],
      processes: 0,
      busiest: [],
      cronJobs: 0,
    })
    await page.goto("/system-users/user/ion")
    await page.waitForLoadState("networkidle")
    await expect(
      rowsIn(page, "Right now").filter({ hasText: "pts/8" }).getByRole("button", { name: "End" }),
    ).toHaveCount(0)
    await rowsIn(page, "Right now")
      .filter({ hasText: "pts/7" })
      .getByRole("button", { name: "End" })
      .click()
    const sent = write(page, (r) => r.url().includes("/ion/sessions"))
    await page.getByRole("dialog").getByRole("button", { name: "End" }).click()
    const params = new URL((await sent).url()).searchParams
    expect(params.get("session")).toBe("7")
    expect(params.get("pid")).toBeNull()
  })

  test("a sign-in that ended before End was pressed leaves the list at once", async ({ page }) => {
    await mockSystemUsers(page)
    const base = { user: "ion", from: "198.51.100.23", isSsh: true }
    let gone = false
    await page.route(pathIs("/system-users/ion/activity"), (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            contentType: "application/json",
            body: JSON.stringify({
              sessions: gone ? [] : [{ ...base, tty: "pts/7", pid: 4242 }],
              processes: 0,
              busiest: [],
              cronJobs: 1,
            }),
          })
        : route.fallback(),
    )
    await page.route(pathIs("/system-users/ion/sessions"), (route) => {
      if (route.request().method() !== "DELETE") return route.fallback()
      gone = true
      return route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({
          error: "session_not_found",
          message: "That login is no longer running; it may have ended already.",
        }),
      })
    })
    await page.goto("/system-users/user/ion")
    await page.waitForLoadState("networkidle")
    const row = rowsIn(page, "Right now").filter({ hasText: "pts/7" })
    await row.getByRole("button", { name: "End" }).click()
    await page.getByRole("dialog").getByRole("button", { name: "End" }).click()
    // Read again at once, not at the next poll fifteen seconds on.
    await expect(row).toHaveCount(0, { timeout: 5000 })
  })

  test("an idle account draws no Right now section at all", async ({ page }) => {
    await open(page, "/system-users/user/zoro")
    await expect(page.getByRole("region", { name: "Right now" })).toHaveCount(0)
  })

  test("an account that is not there says so, with the way back", async ({ page }) => {
    await open(page, "/system-users/user/nobody-here")
    await expect(page.locator("[data-slot='empty-state']")).toContainText(
      "No account named nobody-here on this host",
    )
    await expect(page.getByRole("link", { name: "Back to the accounts" })).toHaveAttribute(
      "href",
      "/system-users",
    )
  })

  test("its line is where it will be while the account is read", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await mockSystemUsers(page)
    const release = await hold(page, "/system-users/ion")
    await page.goto("/system-users/user/ion")
    const line = page.locator("[data-slot='host-identity']")
    await expect(line).toContainText("Reading ion")
    await risen(page)
    const before = await box(line)
    release()
    await expect(line).toContainText("uid 1002")
    await risen(page)
    const after = await box(line)
    expect(Math.abs(after.y - before.y)).toBeLessThan(1)
    expect(Math.abs(after.x - before.x)).toBeLessThan(1)
  })
})

test.describe("an account's settings", () => {
  test("are one column of sections under one bar", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, "/system-users/user/ion?tab=settings")
    const column = page.locator("[data-slot='account-settings']")
    for (const title of ["Profile", "Password rules and expiry", "Limits"]) {
      await expect(column.getByRole("heading", { name: title, exact: true })).toBeVisible()
    }
    await expect(page.locator("details")).toHaveCount(0)
    for (const name of ["Save profile", "Save rules", "Save limits"]) {
      await expect(page.getByRole("button", { name })).toHaveCount(0)
    }
    await expect(saveBar(page)).toHaveCount(0)
    const width = (await box(column)).width
    expect(width).toBeLessThanOrEqual(768)
  })

  test("an open Shell picker keeps both save shortcuts off the profile", async ({ page }) => {
    await open(page, "/system-users/user/ion?tab=settings")
    const patches: string[] = []
    page.on("request", (request) => {
      if (request.method() === "PATCH") patches.push(request.url())
    })
    const fullName = page.getByLabel("Full name")
    await fullName.fill("Ion P.")
    await expect(saveBar(page)).toContainText("1 unsaved change")
    const shell = page.getByRole("combobox", { name: "Shell", exact: true })
    await shell.click()
    const picker = page.getByRole("listbox")
    const selected = picker.getByRole("option", { name: "/bin/bash", exact: true })
    const highlighted = picker.getByRole("option", { name: "/bin/sh", exact: true })
    await expect(selected).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(highlighted).toBeFocused()
    for (const chord of ["Control+s", "Meta+s"]) {
      await page.keyboard.press(chord)
      await expect(highlighted).toBeFocused()
      await expect(selected).toHaveAttribute("data-state", "checked")
    }
    await page.keyboard.press("Escape")
    await expect(shell).toBeFocused()
    await expect(shell).toContainText("/bin/bash")
    await expect(fullName).toHaveValue("Ion P.")
    await expect(saveBar(page)).toContainText("1 unsaved change")
    expect(patches).toEqual([])
  })

  test("two forms that hold an edit are two writes, each what it was", async ({ page }) => {
    await open(page, "/system-users/user/ion?tab=settings")
    await page.getByLabel("Full name").fill("Ion P.")
    await page.getByLabel("Memory").fill("4")
    await expect(saveBar(page)).toContainText("2 unsaved changes")
    await expect(saveBar(page)).toContainText("Profile and Limits")
    const profile = write(
      page,
      (r) => r.method() === "PATCH" && r.url().endsWith("/system-users/ion"),
    )
    const limits = write(page, (r) => r.method() === "PUT" && r.url().endsWith("/ion/limits"))
    await saveBar(page).getByRole("button", { name: /Save/ }).click()
    expect((await profile).postDataJSON()).toEqual({ comment: "Ion P." })
    expect((await limits).postDataJSON()).toEqual({
      cpuPercent: 0,
      memoryBytes: 4 * 1024 ** 3,
      tasks: 0,
    })
  })

  test("an account number and limits hold Save before any write, even with a rename", async ({
    page,
  }) => {
    await open(page, "/system-users/user/ion?tab=settings")
    const writes: object[] = []
    page.on("request", (request) => {
      if (request.method() !== "GET" && request.url().includes("/api/v1/system-users/ion"))
        writes.push(request.postDataJSON())
    })
    const username = page.getByLabel("Username")
    const number = page.getByLabel("Account number")
    const memory = page.getByLabel("Memory")
    const save = saveBar(page).getByRole("button", { name: /Save/ })
    await username.fill("ionp")
    await number.fill("1200")
    await memory.fill("4")
    await expect(saveBar(page)).toContainText("3 unsaved changes")
    await expect(save).toBeDisabled()
    await expect(saveBar(page)).toContainText("Save the account number and limits separately")
    await page.keyboard.press("Control+s")
    await expect(username).toHaveValue("ionp")
    await expect(number).toHaveValue("1200")
    await expect(memory).toHaveValue("4")

    await number.fill("1002")
    await expect(save).toBeEnabled()
    await expect(saveBar(page)).toContainText("Profile and Limits")
    await username.fill("ion")
    await number.fill("1200")
    await expect(save).toBeDisabled()
    await memory.fill("")
    await expect(save).toBeEnabled()
    expect(writes).toEqual([])

    // The address stays the same. The limits read there now belong to a different number.
    const account = {
      ...people.find((user) => user.username === "ion"),
      uid: 1200,
      failedAttempts: { available: true, count: 0 },
      shells: defaults.shells,
    }
    await page.route(pathIs("/system-users/ion"), (route) => route.fulfill({ json: account }))
    await answer(page, "/system-users/ion/limits", {
      cpuPercent: 0,
      memoryBytes: 2 * 1024 ** 3,
      tasks: 0,
      systemd: true,
    })
    await save.click()
    await expect(page.locator("[data-slot='host-identity']")).toContainText("uid 1200")
    await expect(memory).toHaveValue("2")
    expect(writes).toEqual([{ uid: 1200 }])
  })

  test("limits stay held while a new account number is waiting for its own reading", async ({
    page,
  }) => {
    await open(page, "/system-users/user/ion?tab=settings")
    const number = page.getByLabel("Account number")
    const memory = page.getByLabel("Memory")
    await expect(number).toHaveValue("1002")
    await expect(memory).toBeEnabled()
    const again = Promise.withResolvers<void>()
    const writes: object[] = []
    let checking = false
    await page.route(pathIs("/system-users/ion"), async (route) => {
      if (route.request().method() === "GET") {
        checking = true
        await again.promise
      } else {
        writes.push(route.request().postDataJSON())
      }
      return route.fulfill({
        json: {
          ...people.find((user) => user.username === "ion"),
          uid: 1200,
          failedAttempts: { available: true, count: 0 },
          shells: defaults.shells,
        },
      })
    })
    const save = saveBar(page).getByRole("button", { name: /Save/ })
    await number.fill("1200")
    try {
      await save.click()
      await expect.poll(() => checking).toBe(true)
      await page.getByLabel("Username").fill("ionp")
      await memory.fill("4")
      for (const former of ["01002", "1002"]) {
        await number.fill(former)
        await expect(saveBar(page)).toContainText("Save the account number and limits separately")
        await expect(save).toBeDisabled()
        await page.keyboard.press("Control+s")
      }
      expect(writes).toEqual([{ uid: 1200 }])
    } finally {
      again.resolve()
    }
    await expect(page.locator("[data-slot='host-identity']")).toContainText("uid 1200")
  })

  test("a deferred rename locks the profile through password rules and limits", async ({
    page,
  }) => {
    await open(page, "/system-users/user/ion?tab=settings")
    const rules = Promise.withResolvers<void>()
    const limits = Promise.withResolvers<void>()
    const writes: object[] = []
    await page.route(/\/api\/v1\/system-users\/ion(\/limits)?$/, async (route) => {
      const request = route.request()
      if (request.method() === "GET") return route.fallback()
      const body = request.postDataJSON()
      writes.push(body)
      if (body.newName) return route.fulfill({ status: 403, json: refused })
      await (body.aging ? rules : limits).promise
      return route.fallback()
    })
    const username = page.getByLabel("Username")
    const warn = page.getByLabel("Warn before it expires")
    const memory = page.getByLabel("Memory")
    await username.fill("ionp")
    await warn.fill("14")
    await memory.fill("4")
    await expect(saveBar(page)).toContainText("3 unsaved changes")
    await saveBar(page).getByRole("button", { name: /Save/ }).click()
    try {
      await expect.poll(() => writes.length).toBe(1)
      await expect(username).toBeDisabled()
      await expect(page.getByRole("combobox", { name: "Shell", exact: true })).toBeDisabled()
      await expect(memory).toBeDisabled()
      rules.resolve()
      await expect.poll(() => writes.length).toBe(2)
      await expect(username).toBeDisabled()
      await expect(page.getByLabel("Account number")).toBeDisabled()
      await expect(warn).toBeDisabled()
    } finally {
      rules.resolve()
      limits.resolve()
    }
    await expect(username).toBeEnabled()
    await expect(username).toHaveValue("ionp")
    expect(writes).toMatchObject([
      { aging: { warnDays: 14 } },
      { memoryBytes: 4 * 1024 ** 3 },
      { newName: "ionp" },
    ])
    await username.fill("ion-retry")
    await expect(username).toHaveValue("ion-retry")
    expect(writes).toHaveLength(3)
  })

  for (const failure of [undefined, "Password rules", "Limits"]) {
    const title = failure
      ? `a refusal in ${failure} keeps that edit and the rename for retry`
      : "a rename waits for password rules and limits at the original address"
    test(title, async ({ page }) => {
      await mockSystemUsers(page)
      const account = {
        ...people.find((user) => user.username === "ion"),
        failedAttempts: { available: true, count: 0 },
        shells: defaults.shells,
      }
      const limits = { cpuPercent: 0, memoryBytes: 0, tasks: 0, systemd: true }
      const writes: string[] = []
      let refuse = failure
      await answer(page, "/system-users/ionp/disk", { bytes: 0 })
      await page.route(/\/api\/v1\/system-users\/(ion|ionp)(\/limits)?$/, (route) => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        const isLimits = path.endsWith("/limits")
        if (path !== `/api/v1/system-users/${account.username}${isLimits ? "/limits" : ""}`) {
          return route.fulfill({ status: 404, json: { error: "not found" } })
        }
        if (request.method() !== "GET") {
          const { newName, aging, memoryBytes } = request.postDataJSON()
          const section = isLimits ? "Limits" : newName ? "Profile" : "Password rules"
          writes.push(section)
          if (section === refuse) {
            refuse = undefined
            return route.fulfill({ status: 403, json: refused })
          }
          if (isLimits) limits.memoryBytes = memoryBytes
          else if (newName) account.username = newName
          else account.aging = aging
        }
        return route.fulfill({ json: isLimits ? limits : account })
      })

      await page.goto("/system-users/user/ion?tab=settings")
      const username = page.getByLabel("Username")
      const warn = page.getByLabel("Warn before it expires")
      const memory = page.getByLabel("Memory")
      await username.fill("ionp")
      await warn.fill("14")
      await memory.fill("4")
      await expect(saveBar(page)).toContainText("3 unsaved changes")
      const save = saveBar(page).getByRole("button", { name: /Save/ })
      await save.click()
      if (failure) {
        await expect(saveBar(page)).toContainText("2 unsaved changes")
        await expect(saveBar(page)).toContainText(`Profile and ${failure}`)
        await expect(page).toHaveURL("/system-users/user/ion?tab=settings")
        await expect(username).toHaveValue("ionp")
        await expect(warn).toHaveValue("14")
        await expect(memory).toHaveValue("4")
        expect(writes).toEqual(["Password rules", "Limits"])
        await save.click()
      }

      await expect(page).toHaveURL("/system-users/user/ionp?tab=settings")
      await expect(username).toHaveValue("ionp")
      await expect(warn).toHaveValue("14")
      await expect(memory).toHaveValue("4")
      await expect(saveBar(page)).toHaveCount(0)
      expect(writes).toEqual(["Password rules", "Limits", ...(failure ? [failure] : []), "Profile"])
    })
  }

  test("the rules of an account carry its expiry only where that was typed", async ({ page }) => {
    await open(page, "/system-users/user/ion?tab=settings")
    const patched = (r: Request) => r.method() === "PATCH" && r.url().endsWith("/system-users/ion")
    const aging = { maxDays: 180, minDays: 0, warnDays: 14, inactiveDays: -1 }
    await page.getByLabel("Warn before it expires").fill("14")
    const rules = write(page, patched)
    await saveBar(page).getByRole("button", { name: /Save/ }).click()
    expect((await rules).postDataJSON()).toEqual({ aging })

    await page.getByLabel("Account expires").fill("2031-05-01")
    const dated = write(page, patched)
    await saveBar(page).getByRole("button", { name: /Save/ }).click()
    expect((await dated).postDataJSON()).toMatchObject({ expiresOn: "2031-05-01" })
  })

  test("saving the rules of a disabled account does not enable it", async ({ page }) => {
    await open(page, "/system-users/user/alex?tab=settings")
    // Its expiry is how the host keeps it disabled, so it is not this form's.
    await expect(page.getByLabel("Account expires")).toBeDisabled()
    await page.getByLabel("Warn before it expires").fill("14")
    const sent = write(
      page,
      (r) => r.method() === "PATCH" && r.url().endsWith("/system-users/alex"),
    )
    await saveBar(page).getByRole("button", { name: /Save/ }).click()
    const body = (await sent).postDataJSON()
    expect(body).not.toHaveProperty("expiresOn")
    expect(body.aging.warnDays).toBe(14)
  })

  test("an edit is still held, and its bar still up, while another view is looked at", async ({
    page,
  }) => {
    await open(page, "/system-users/user/ion?tab=settings")
    await page.getByLabel("Full name").fill("Ion P.")
    await page.getByRole("tab", { name: "Overview" }).click()
    await expect(page.locator("[data-slot='account-settings']")).toBeHidden()
    await expect(saveBar(page)).toContainText("1 unsaved change")
    await page.getByRole("tab", { name: "Settings" }).click()
    await expect(page.getByLabel("Full name")).toHaveValue("Ion P.")
  })

  for (const [command, destination] of [
    ["Terminal", /\/terminal\?as=ion$/],
    ["Files", /\/files\?path=%2Fhome%2Fion$/],
  ] as const) {
    test(`${command} asks before leaving a profile edit and never saves it`, async ({ page }) => {
      await open(page, "/system-users/user/ion?tab=settings")
      const writes: string[] = []
      page.on("request", (request) => {
        if (request.method() !== "GET" && request.url().includes("/api/v1/system-users/ion"))
          writes.push(request.method())
      })
      const leave = async () => {
        const line = page.locator("[data-slot='host-identity']")
        if (command === "Terminal") await line.getByRole("button", { name: command }).click()
        else {
          await line.getByRole("button", { name: "More for ion", exact: true }).click()
          await page.getByRole("menuitem", { name: command, exact: true }).click()
        }
      }
      const fullName = page.getByLabel("Full name")
      await fullName.fill("Ion P.")
      await expect(saveBar(page)).toContainText("1 unsaved change")
      await leave()
      const question = page.getByRole("dialog", { name: "Unsaved changes" })
      await expect(question).toContainText("Profile")
      const keep = question.getByRole("button", { name: "Keep editing" })
      await expect(keep).toBeFocused()
      await keep.click()
      await expect(page).toHaveURL(/\/system-users\/user\/ion\?tab=settings$/)
      await expect(fullName).toHaveValue("Ion P.")
      await leave()
      await question.getByRole("button", { name: "Discard and go on" }).click()
      await expect(page).toHaveURL(destination)
      expect(writes).toEqual([])
    })
  }

  test("an emptied number holds the save rather than sending 0", async ({ page }) => {
    await open(page, "/system-users/user/ion?tab=settings")
    await page.getByLabel("Account number").fill("")
    await expect(page.getByText("A whole number, 0 or more.")).toBeVisible()
    await expect(saveBar(page).getByRole("button", { name: /Save/ })).toBeDisabled()
    await page.getByRole("tab", { name: "Overview" }).click()
    await expect(page.locator("[data-slot='account-settings']")).toBeHidden()
    await saveBar(page).getByRole("button", { name: "Fix “Account number” before saving" }).click()
    await expect(page).toHaveURL(/\?tab=settings$/)
    await expect(page.getByLabel("Account number")).toBeFocused()
    await expect(page.getByLabel("Account number")).toHaveValue("")
    await saveBar(page).getByRole("button", { name: "Discard" }).click()
    await expect(page.getByLabel("Account number")).toHaveValue("1002")
    await expect(saveBar(page)).toHaveCount(0)
  })
})

test.describe("deleting", () => {
  async function dialog(page: Page, name: string) {
    await open(page, `/system-users/user/${name}`)
    await page.getByRole("button", { name: `More for ${name}`, exact: true }).click()
    await page.getByRole("menuitem", { name: "Delete" }).click()
    return page.locator("[data-slot='account-removal']")
  }

  test("reads what would go before anything does", async ({ page }) => {
    const removal = await dialog(page, "ion")
    await expect(removal).toContainText("/home/ion")
    await expect(removal).toContainText("3.2 GB")
    await expect(removal).toContainText("12 processes")
    await expect(removal).toContainText("/srv/shop/uploads")
    await expect(removal).toContainText("It also owns files elsewhere")
  })

  test("Delete account starts on Cancel, fits each home choice and waits for a pending archive", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 780 })
    const removal = await dialog(page, "ion")
    const modal = page.getByRole("dialog", { name: "Delete ion" })
    const cancel = modal.getByRole("button", { name: "Cancel" })
    await expect(removal).toBeVisible()
    await expect(cancel).toBeFocused()
    const requests: string[] = []
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(pathIs("/system-users/ion"), async (route) => {
      if (route.request().method() !== "DELETE") return route.fallback()
      requests.push(new URL(route.request().url()).searchParams.get("home") ?? "")
      await gate
      return route.fulfill({ json: { archive: "/var/backups/ion.tar.gz" } })
    })
    await page.keyboard.press("Space")
    await expect(modal).toHaveCount(0)
    expect(requests).toEqual([])
    await expect(page.getByRole("button", { name: "More for ion", exact: true })).toBeFocused()
    await page.getByRole("button", { name: "More for ion", exact: true }).click()
    await page.getByRole("menuitem", { name: "Delete" }).click()
    await expect(removal.getByRole("radio", { name: "Keep it" })).toBeChecked()
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 780 })
      for (const choice of await removal.getByRole("radio").all()) await expectTextFits(choice)
    }
    await removal.getByRole("radio", { name: "Archive, then remove" }).click()
    await expect(removal.getByLabel(/Type ion/)).toHaveCount(0)
    const confirm = modal.getByRole("button", { name: "Delete account" })
    try {
      await confirm.click()
      await expect.poll(() => requests).toEqual(["archive"])
      await expect(cancel).toBeDisabled()
      await expect(confirm).toBeDisabled()
      await page.keyboard.press("Escape")
      await expect(modal).toBeVisible()
      expect(requests).toHaveLength(1)
    } finally {
      release()
    }
    await expect(page).toHaveURL(/\/system-users$/)
  })

  test("asked again, it offers nothing until the server has said again what would go", async ({
    page,
  }) => {
    await expect(await dialog(page, "ion")).toContainText("12 processes")
    const modal = page.getByRole("dialog", { name: "Delete ion" })
    await modal.getByRole("button", { name: "Cancel" }).click()
    await expect(modal).toHaveCount(0)
    // An answer that has only just landed would do for the dialog opened again.
    await page.waitForTimeout(FRESH_MS)
    let answer = () => {}
    const held = new Promise<void>((resolve) => (answer = resolve))
    await page.route(pathIs("/system-users/ion/removal"), async (route) => {
      await held
      await route.fallback()
    })
    await page.getByRole("button", { name: "More for ion", exact: true }).click()
    await page.getByRole("menuitem", { name: "Delete" }).click()
    const confirm = modal.getByRole("button", { name: "Delete account" })
    await expect(confirm).toBeDisabled()
    await expect(modal).not.toContainText("12 processes")
    answer()
    await expect(modal).toContainText("12 processes")
    await expect(confirm).toBeEnabled()
  })

  test("removing a home takes the typed name; keeping it does not", async ({ page }) => {
    const removal = await dialog(page, "ion")
    const confirm = page.getByRole("button", { name: "Delete account" })
    await expect(confirm).toBeEnabled()
    await removal.getByRole("radio", { name: "Remove", exact: true }).click()
    await expect(confirm).toBeDisabled()
    await removal.getByLabel("Type ion to remove its home for good").fill("ion")
    await expect(confirm).toBeEnabled()
    const sent = write(
      page,
      (r) => r.method() === "DELETE" && r.url().includes("/system-users/ion"),
    )
    await confirm.click()
    const request = await sent
    expect(new URL(request.url()).searchParams.get("home")).toBe("delete")
    expect(request.headers()["x-confirm"]).toBe("ion")
  })

  test("keeping the home can hand its files to somebody", async ({ page }) => {
    const removal = await dialog(page, "ion")
    await removal.getByRole("combobox").click()
    await page.getByRole("option", { name: "deploy" }).click()
    const sent = write(page, (r) => r.method() === "DELETE")
    await page.getByRole("button", { name: "Delete account" }).click()
    const query = new URL((await sent).url()).searchParams
    expect(query.get("home")).toBe("keep")
    expect(query.get("transferTo")).toBe("deploy")
    expect(query.get("endSessions")).toBe("true")
  })
})

test("an account sharing another's number can only lose its name", async ({ page }) => {
  await mockSystemUsers(page)
  await page.route("**/api/v1/system-users/deploy/removal", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        username: "deploy",
        home: "/root",
        homeExists: true,
        homeBytes: 0,
        homeUnsafe: true,
        processes: 0,
        cronJobs: false,
        sshKeys: 0,
        sudoRules: [],
        elsewhere: [],
        elsewhereTruncated: false,
        sharesNumber: "root",
      }),
    }),
  )
  await page.goto("/system-users/user/deploy")
  await page.waitForLoadState("networkidle")
  await page.getByRole("button", { name: "More for deploy", exact: true }).click()
  await page.getByRole("menuitem", { name: "Delete" }).click()
  const removal = page.locator("[data-slot='account-removal']")
  await expect(removal).toContainText("It has the same number as root")
  // Nothing here may be aimed at a number somebody else has.
  await expect(removal.getByRole("radio")).toHaveCount(0)
  const sent = write(page, (r) => r.method() === "DELETE")
  await page.getByRole("button", { name: "Delete account" }).click()
  const query = new URL((await sent).url()).searchParams
  expect(query.get("home")).toBe("keep")
  expect(query.get("endSessions")).toBe("false")
  expect(query.get("transferTo")).toBeNull()
})

for (const path of ["/system-users", "/system-users/groups"]) {
  test(`enlarged desktop names and menus stay together on ${path}`, async ({ page }) => {
    await open(page, path)
    const rows = cards(page)
    await expect(rows.first()).toBeVisible()
    await risen(page)
    for (const size of [100, 200, 100]) {
      await page.evaluate((scale) => {
        document.documentElement.style.fontSize = `${scale}%`
      }, size)
      await expect
        .poll(() =>
          rows.evaluateAll((all) =>
            all.flatMap((row) => {
              const name = row.querySelector<HTMLElement>("[data-slot=choice-press]")!
              const menu = row.querySelector<HTMLElement>("button[aria-label^='More for']")!
              const subject = name.getBoundingClientRect()
              const more = menu.getBoundingClientRect()
              const box = row.getBoundingClientRect()
              return subject.width > 0 &&
                subject.height > 0 &&
                more.width > 0 &&
                subject.left >= box.left - 1 &&
                more.right <= box.right + 1 &&
                more.right <= innerWidth &&
                (subject.right <= more.left || subject.top >= more.bottom)
                ? []
                : [name.getAttribute("aria-label")]
            }),
          ),
        )
        .toEqual([])
    }
    const first = rows.first()
    const name = first.getByRole("link")
    await name.focus()
    await expect(name).toBeFocused()
    await first.getByRole("button", { name: /^More for/ }).click()
    await expect(page.getByRole("menu")).toBeVisible()
    expect(new URL(page.url()).pathname).toBe(path)
  })
}

test.describe("a new account", () => {
  test("a privileged role stays explicit when larger text stacks the choices and the summary", async ({
    page,
  }) => {
    await open(page, "/system-users/new")
    const types = page.getByRole("radiogroup", { name: "Account type" })
    const admin = types.getByRole("radio", { name: "Administrator" })
    const summary = page.getByRole("region", { name: "Account summary" })
    await types.getByRole("radio", { name: "Person" }).press("ArrowRight")
    await expect(admin).toBeChecked()
    await expect(summary).toContainText("Root, asks for its password")
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%"
    })
    await expect
      .poll(
        async () =>
          new Set(
            await types
              .getByRole("radio")
              .evaluateAll((choices) =>
                choices.map((choice) => Math.round(choice.getBoundingClientRect().top)),
              ),
          ).size,
      )
      .toBe(5)
    await expectTextFits(admin.getByText("Administrator", { exact: true }))
    await expectTextFits(admin.getByText("Root access with a password"))
    await expect(admin).toBeChecked()
    const rootAccess = summary.getByText("Root, asks for its password")
    await expectTextFits(rootAccess, { scroll: true })
    const form = await box(page.locator("[data-slot=flow-panel]"))
    expect((await box(summary)).y).toBeGreaterThanOrEqual(form.y + form.height)
    await expect(page.getByRole("radio", { name: "Asks for password" })).toBeChecked()
  })

  test("the way in is the question, so it cannot make a zoro by accident", async ({ page }) => {
    await open(page, "/system-users/new")
    await expect(page.locator("[data-register='flow']")).toHaveCount(1)
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Who is this account for?")
    await page.getByLabel("Username").fill("zoro")
    const create = page.getByRole("button", { name: "Create account" })
    // A name is not enough: there is no key yet.
    await expect(create).toBeDisabled()
    await page.getByRole("radio", { name: "Nobody directly" }).click()
    await expect(create).toBeEnabled()
    const sent = write(page, (r) => r.url().endsWith("/system-users/"))
    await create.click()
    const body = (await sent).postDataJSON()
    expect(body.username).toBe("zoro")
    expect(body.noSignIn).toBe(true)
  })

  test("a template sets what it stands for, under real marks", async ({ page }) => {
    await open(page, "/system-users/new")
    const kinds = page.locator("[data-slot='choice-card']")
    await expect(kinds).toHaveCount(5)
    await expect(
      kinds.filter({ hasText: "Developer" }).locator("img[src='/logos/docker.svg']"),
    ).toHaveCount(1)
    const types = page.getByRole("radiogroup", { name: "Account type" })
    await expect(types.getByRole("radio")).toHaveCount(5)
    await risen(page)
    const tops = await kinds.evaluateAll((all) =>
      all.map((card) => Math.round(card.getBoundingClientRect().top)),
    )
    expect(new Set(tops).size).toBe(1)
    const person = types.getByRole("radio", { name: "Person" })
    await expect(person).toBeChecked()
    await person.press("ArrowRight")
    await expect(types.getByRole("radio", { name: "Administrator" })).toBeChecked()
    await expect(page.getByRole("radio", { name: "Asks for password" })).toHaveAttribute(
      "aria-checked",
      "true",
    )
    // Its sudo asks for a password, so a password is the way in it starts with.
    await expect(page.getByRole("radio", { name: "Password", exact: true })).toHaveAttribute(
      "aria-checked",
      "true",
    )
    await expect(page.locator("#new-shell")).toContainText("/bin/bash")
    await types.getByRole("radio", { name: "Service" }).click()
    await expect(page.getByText("How do they sign in?")).toHaveCount(0)
  })

  test("a username the host would refuse is said before the server is asked", async ({ page }) => {
    await open(page, "/system-users/new")
    await page.getByLabel("Username").fill("Bad Name")
    await expect(page.getByText("Lower-case letters")).toBeVisible()
    await page.getByRole("radio", { name: "Nobody directly" }).click()
    await expect(page.getByRole("button", { name: "Create account" })).toBeDisabled()
  })

  test("the record beside the form says what the answers add up to", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await open(page, "/system-users/new")
    const made = page.locator("[data-slot='new-account-summary']")
    const form = page.locator("[data-slot='flow-panel']")
    // One focused surface, and the record in the column beside it: words,
    // not a wired picture.
    await expect(form).toHaveCount(1)
    await expect(made.locator("svg path")).toHaveCount(0)
    const [formBox, madeBox] = [await box(form), await box(made)]
    expect(madeBox.x).toBeGreaterThan(formBox.x + formBox.width)
    expect(Math.round(madeBox.width)).toBe(352)

    await expect(made).toContainText("An SSH key")
    await expect(made).toContainText("not named yet")
    await expect(made).toContainText("No root access")
    await page.getByLabel("Username").fill("mira")
    await expect(made).toContainText("mira")
    await page.getByRole("radio", { name: "No password", exact: true }).click()
    await expect(made).toContainText("Root, nothing asked")
    await page.getByRole("radio", { name: "None", exact: true }).click()
    await page.getByRole("checkbox", { name: "docker" }).click()
    await expect(made).toContainText("Root by another name")
    await expect(made).toContainText("through docker")
    await page.getByRole("radio", { name: "Nobody directly" }).click()
    await expect(made).toContainText("Nobody directly")
    await page.getByRole("radio", { name: "Service", exact: true }).click()
    await expect(made).toContainText("a service's account has no login")
  })

  test("saving a template is beside the command, not instead of it", async ({ page }) => {
    await open(page, "/system-users/new")
    const actions = page.locator("[data-slot='flow-actions']")
    await expect(actions.getByRole("button", { name: "Create account" })).toBeVisible()
    await page.getByLabel("Username").fill("contractor")
    const sent = write(page, (r) => r.url().endsWith("/system-accounts/templates"))
    await actions.getByRole("button", { name: "Save as template" }).click()
    const body = (await sent).postDataJSON()
    expect(body).toHaveLength(1)
    expect(body[0]).toMatchObject({ id: "contractor", name: "contractor", builtin: false })
  })
})

test.describe("groups", () => {
  test("open on how many reach root, with New group as the command", async ({ page }) => {
    await open(page, "/system-users/groups")
    await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)
    await expect(page.getByRole("table")).toHaveCount(0)
    const line = page.locator("[data-slot='host-identity']")
    await expect(line).toHaveAttribute("data-layout", "project")
    await expect(line).toContainText("3 reach root")
    await expect(line).toContainText("12 groups")
    await expect(line.getByRole("button", { name: "New group" })).toBeVisible()
  })

  test("what reaches root leads, and a private group is not on the list", async ({ page }) => {
    await open(page, "/system-users/groups")
    const rows = cards(page)
    await expect(rows).toHaveCount(4)
    await expect(
      rows.filter({ hasText: "docker" }).locator("img[src='/logos/docker.svg']"),
    ).toHaveCount(1)
    await expect(rows.first()).toContainText("Root")
    // `ion` the account's own group, not the member of `developers`.
    await expect(rows.filter({ hasText: "gid 1000" })).toHaveCount(0)
    await expect(rows.filter({ hasText: "developers" })).toContainText("mira")
  })

  test("the line's verdict narrows the rows to what reaches root", async ({ page }) => {
    await open(page, "/system-users/groups")
    const all = page.getByRole("button", { name: /^All\b/ }).locator("[data-slot=chip-count]")
    await expect(all).toHaveText("4 of 12")
    const search = page.getByLabel("Search the groups")
    await search.fill("docker")
    await expect(cards(page)).toHaveCount(1)
    await expect(cards(page).first().getByRole("link", { name: "Open docker" })).toBeVisible()
    await expect(all).toHaveText("4 of 12")
    await search.fill("")
    await page.getByRole("button", { name: /reach root, only those groups$/ }).click()
    await expect(cards(page)).toHaveCount(3)
    await expect(cards(page).filter({ hasText: "developers" })).toHaveCount(0)
    await page.getByRole("button", { name: /^All/ }).click()
    await expect(cards(page)).toHaveCount(4)
  })

  for (const width of [1280, 390]) {
    test(`every group is one height at ${width}, whoever is in it`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await open(page, "/system-users/groups")
      const all = page.getByRole("button", { name: /^All\b/ }).locator("[data-slot=chip-count]")
      await expect(all).toHaveText("4 of 12")
      await page.getByRole("button", { name: "System groups" }).click()
      await expect(all).toHaveText("12")
      await expect(cards(page)).toHaveCount(12)
      await risen(page)
      // docker has a reach and two members, `ion` neither.
      await expectOneHeight(page.locator("[data-slot='choice-list'] > li"))
    })
  }

  test("the line and the first row are where they will be while the groups are read", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await mockSystemUsers(page)
    const release = await hold(page, "/system-accounts/groups")
    await page.goto("/system-users/groups")
    const line = page.locator("[data-slot='host-identity']")
    const waiting = page.locator("[data-slot='choice-list-skeleton'] > li").first()
    await expect(waiting).toBeVisible()
    await risen(page)
    const before = { line: await box(line), row: await box(waiting) }
    release()
    await expect(cards(page)).toHaveCount(4)
    await risen(page)
    const after = { line: await box(line), row: await box(cards(page).first()) }
    expect(Math.abs(after.line.y - before.line.y)).toBeLessThan(1)
    expect(Math.abs(after.line.height - before.line.height)).toBeLessThan(1)
    expect(Math.abs(after.row.y - before.row.y)).toBeLessThan(1)
    expect(Math.abs(after.row.height - before.row.height)).toBeLessThan(1)
  })

  test("a new group is a name, and opens on its members", async ({ page }) => {
    await open(page, "/system-users/groups")
    await page.getByRole("button", { name: "New group" }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeVisible()
    await dialog.getByLabel("Name").fill("Bad group")
    await expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled()
    await expect(dialog).toContainText("up to 32 characters")
    await page.route(pathIs("/system-accounts/groups"), (route) => {
      const request = route.request()
      if (request.method() !== "POST" || request.postDataJSON().name !== "taken") {
        return route.fallback()
      }
      return route.fulfill({
        status: 409,
        json: { error: { code: "group_exists", message: "That group already exists." } },
      })
    })
    await dialog.getByLabel("Name").fill("taken")
    await dialog.getByLabel("Name").press("Enter")
    await expect(dialog).toContainText("That group already exists.")
    await expect(dialog.getByLabel("Name")).toHaveValue("taken")
    await dialog.getByLabel("Name").fill("developers")
    const sent = write(page, (r) => r.url().endsWith("/system-accounts/groups"))
    await dialog.getByRole("button", { name: "Create" }).click()
    expect((await sent).postDataJSON()).toEqual({ name: "developers" })
    await expect(page).toHaveURL(/\/system-users\/groups\/developers\?tab=members$/)
  })

  test("a group with no package behind it can be deleted from its row", async ({ page }) => {
    await open(page, "/system-users/groups")
    // A package's group asks first, on its own page.
    await page.getByRole("button", { name: "More for docker", exact: true }).click()
    await expect(page.getByRole("menuitem", { name: "Delete" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "More for developers", exact: true }).click()
    await page.getByRole("menuitem", { name: "Delete" }).click()
    const sent = write(
      page,
      (r) => r.method() === "DELETE" && r.url().endsWith("/system-accounts/groups/developers"),
    )
    await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click()
    await sent
  })

  test("the address that named a group lands on that group's page", async ({ page }) => {
    await open(page, "/system-users/groups?group=developers")
    await expect(page).toHaveURL(/\/system-users\/groups\/developers$/)
    await expect(page.locator("[data-slot='host-identity']")).toContainText("developers")
  })
})

test.describe("a group", () => {
  test("is a page of its own: what it gives in words, and the rule that says so", async ({
    page,
  }) => {
    await open(page, "/system-users/groups")
    await cards(page).filter({ hasText: "sudo" }).click()
    await expect(page).toHaveURL(/\/system-users\/groups\/sudo$/)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    const line = page.locator("[data-slot='host-identity']")
    await expect(line).toHaveAttribute("data-layout", "project")
    await expect(line).toContainText("Root, asks for a password")
    await expect(line).toContainText("gid 27")
    await expect(line).toContainText("the system depends on it")

    const gives = page.getByRole("region", { name: "What it gives" })
    await expect(gives.locator("[data-slot='wire-flow']")).toHaveCount(0)
    const panel = page.getByRole("region", { name: "Members", exact: true })
    await expect(panel.getByRole("heading", { name: "Members" })).toBeVisible()
    await expect(panel.locator("[data-slot=panel-count]")).toHaveText("3")
    const members = panel.getByRole("list", { name: "Members" })
    await expect(members.getByRole("listitem")).toHaveCount(3)
    await expect(members.locator("[data-slot=choice-row]")).toHaveCount(3)
    await expect(members).toContainText("uid 1001")
    await expect(members.getByRole("link", { name: "Open zoro" })).toHaveAttribute(
      "href",
      "/system-users/user/zoro",
    )
    await expect(gives).toContainText("through sudo")
    const rule = page.locator("[data-slot='group-rule']")
    await expect(rule).toContainText("%sudo ALL=(ALL:ALL) ALL")
    await expect(rule).toContainText("/etc/sudoers:50")
  })

  test("a group that hands nothing over says so, and draws no rules", async ({ page }) => {
    await open(page, "/system-users/groups/developers")
    await expect(page.locator("[data-slot='host-identity']")).toContainText("Hands nothing over")
    await expect(page.getByRole("region", { name: "What it gives" })).toContainText(
      "Nothing beyond the files it owns.",
    )
    await expect(page.getByRole("region", { name: "Rules" })).toHaveCount(0)
  })

  test("a member link opens the named account and Members edits only the group", async ({
    page,
  }) => {
    await open(page, "/system-users/groups/sudo")
    const members = page.getByRole("list", { name: "Members" })
    await members.getByRole("link", { name: "Open zoro" }).click()
    await expect(page).toHaveURL(/\/system-users\/user\/zoro$/)
    await page.goBack()
    await expect(members).toBeVisible()
    await choosePageView(page, "Members")
    await expect(page).toHaveURL(/\/system-users\/groups\/sudo\?tab=members$/)
    await expect(page.getByRole("switch", { name: "zoro" })).toBeChecked()
    await expect(saveBar(page)).toHaveCount(0)
  })

  test("its members are switches, staged until the page's Save", async ({ page }) => {
    await open(page, "/system-users/groups/developers?tab=members")
    await expect(page.getByRole("tab", { name: /Members/ })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await expect(page.getByRole("switch", { name: "mira" })).toBeChecked()
    await expect(saveBar(page)).toHaveCount(0)
    await page.getByRole("switch", { name: "zoro" }).click()
    await expect(saveBar(page)).toContainText("1 unsaved change")
    const sent = write(page, (r) => r.url().includes("/system-accounts/groups/developers"))
    await saveBar(page).getByRole("button", { name: /Save/ }).click()
    const request = await sent
    expect(request.method()).toBe("PATCH")
    const body = request.postDataJSON()
    expect(Object.keys(body)).toEqual(["members"])
    expect(body.members.sort()).toEqual(["alex", "ion", "mira", "zoro"])
    expect(new URL(request.url()).searchParams.get("allowSystem")).toBeNull()
  })

  test("a second Save leaves whom somebody else put in meanwhile", async ({ page }) => {
    const developers = {
      name: "developers",
      gid: 1100,
      members: ["ion", "mira"],
      primary: [],
      system: false,
      rootEquivalent: false,
      sudoRules: [],
      protected: false,
    }
    await mockSystemUsers(page)
    await page.route(pathIs("/system-accounts/groups"), (route) =>
      route.fulfill({ json: [developers] }),
    )
    const sent: string[][] = []
    let saved = () => {}
    await page.route(pathIs("/system-accounts/groups/developers"), async (route) => {
      const { members } = route.request().postDataJSON() as { members: string[] }
      sent.push([...members].sort())
      await new Promise<void>((done) => (saved = done))
      developers.members = members
      await route.fulfill({ json: {} })
    })
    await page.goto("/system-users/groups/developers?tab=members")
    await page.getByRole("switch", { name: "zoro" }).click()
    // A Save takes a reading of the last five seconds (`IN_HAND_MS`) for what the server has.
    await page.waitForTimeout(5_100)
    developers.members = ["ion", "mira", "www-data"]
    const save = saveBar(page).getByRole("button", { name: /Save/ })
    await save.click()
    await expect.poll(() => sent).toEqual([["ion", "mira", "www-data", "zoro"]])
    // Ticked and taken back while the first Save is on its way.
    await page.getByRole("switch", { name: "alex" }).click()
    await page.getByRole("switch", { name: "zoro" }).click()
    saved()
    await expect(saveBar(page)).toContainText("2 unsaved changes")
    await expect(page.getByRole("switch", { name: "www-data" })).toBeChecked()
    await expect(page.getByRole("switch", { name: "zoro" })).not.toBeChecked()
    await save.click()
    await expect.poll(() => sent[1]).toEqual(["alex", "ion", "mira", "www-data"])
    saved()
    await expect(saveBar(page).getByText(/unsaved/)).toHaveCount(0)
  })

  test("a member the people's list does not hold is shown, so it can be taken out", async ({
    page,
  }) => {
    await mockSystemUsers(page)
    await answer(page, "/system-accounts/groups", [
      {
        name: "developers",
        gid: 1100,
        members: ["ion", "www-data"],
        primary: ["caddy"],
        system: false,
        rootEquivalent: false,
        sudoRules: [],
        protected: false,
      },
    ])
    await page.goto("/system-users/groups/developers?tab=members")
    await expect(page.getByRole("switch", { name: "www-data" })).toBeChecked()
    // The account it is the main group of is in it by its own setting.
    const members = page.locator("[data-slot='group-members']")
    await expect(members).toContainText("caddy")
    await expect(page.getByRole("switch", { name: "caddy" })).toHaveCount(0)
    await expect(members.getByRole("link", { name: "its main group" })).toHaveAttribute(
      "href",
      "/system-users/user/caddy?tab=settings",
    )
  })

  test("its name and number are one write with its members, as they were", async ({ page }) => {
    await open(page, "/system-users/groups/developers?tab=members")
    await page.getByRole("switch", { name: "zoro" }).click()
    await page.getByRole("tab", { name: "Settings" }).click()
    await expect(page).toHaveURL(/\?tab=settings$/)
    await page.getByLabel("Name", { exact: true }).fill("devs")
    await page.getByLabel("Number", { exact: true }).fill("1200")
    await expect(saveBar(page)).toContainText("3 unsaved changes")
    const sent = write(page, (r) => r.url().includes("/system-accounts/groups/developers"))
    await saveBar(page).getByRole("button", { name: /Save/ }).click()
    const body = (await sent).postDataJSON()
    expect(body.members.sort()).toEqual(["alex", "ion", "mira", "zoro"])
    expect(body.gid).toBe(1200)
    expect(body.newName).toBe("devs")
    await expect(page).toHaveURL(/\/system-users\/groups\/devs\?tab=settings$/)
  })

  test("an emptied number holds the save rather than sending group 0", async ({ page }) => {
    await open(page, "/system-users/groups/developers?tab=settings")
    await page.getByLabel("Number", { exact: true }).fill("")
    await expect(page.getByText("A whole number, 0 or more.")).toBeVisible()
    await expect(saveBar(page).getByRole("button", { name: /Save/ })).toBeDisabled()
  })

  test("a package's group is held until its changes are allowed, and then says so", async ({
    page,
  }) => {
    await open(page, "/system-users/groups/docker?tab=settings")
    await expect(page.getByLabel("Name", { exact: true })).toBeDisabled()
    await expect(page.getByRole("button", { name: "Delete group" })).toBeDisabled()
    await expect(page.getByRole("button", { name: "More for docker", exact: true })).toHaveCount(0)
    await page.getByRole("button", { name: "Allow changes" }).click()
    await page.getByLabel("Number", { exact: true }).fill("990")
    const sent = write(page, (r) => r.url().includes("/system-accounts/groups/docker"))
    await saveBar(page).getByRole("button", { name: /Save/ }).click()
    const request = await sent
    expect(new URL(request.url()).searchParams.get("allowSystem")).toBe("true")
    expect(request.postDataJSON()).toEqual({ members: ["deploy", "ion"], gid: 990 })
  })

  test("a group the system depends on keeps its name, number and existence", async ({ page }) => {
    await open(page, "/system-users/groups/sudo?tab=settings")
    await expect(page.getByLabel("Name", { exact: true })).toBeDisabled()
    await expect(page.getByLabel("Number", { exact: true })).toBeDisabled()
    await expect(page.getByRole("button", { name: "Allow changes" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Delete group" })).toHaveCount(0)
  })

  test("deleting asks first, then goes back to the groups", async ({ page }) => {
    await open(page, "/system-users/groups/developers")
    await page.getByRole("button", { name: "More for developers", exact: true }).click()
    await page.getByRole("menuitem", { name: "Delete group" }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("Delete the group developers")
    const sent = write(
      page,
      (r) => r.method() === "DELETE" && r.url().includes("/system-accounts/groups/developers"),
    )
    await dialog.getByRole("button", { name: "Delete" }).click()
    await sent
    await expect(page).toHaveURL(/\/system-users\/groups$/)
  })

  test("a group keeps the Members view and its own address", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, "/system-users/groups/docker?tab=members")
    const rail = page.locator("[data-slot='group-rail']")
    await expect(page.getByRole("tab", { name: /^Members/ })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await expect(rail).toHaveCount(0)
    await expect(page.getByRole("button", { name: /^(Previous|Next) group$/ })).toHaveCount(0)
    await page.keyboard.press("Alt+ArrowDown")
    await expect(page).toHaveURL("/system-users/groups/docker?tab=members")
  })

  test("a group outside the list opens directly", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, "/system-users/groups/adm")
    const rail = page.locator("[data-slot='group-rail']")
    await expect(rail).toHaveCount(0)
    await expect(page.locator("[data-slot='host-identity']")).toContainText("Reads the system logs")
  })

  test("a group that is not there says so, with the way back", async ({ page }) => {
    await open(page, "/system-users/groups/nothing")
    await expect(page.locator("[data-slot='empty-state']")).toContainText(
      "No group named nothing on this host",
    )
    await expect(page.getByRole("link", { name: "Back to the groups" })).toHaveAttribute(
      "href",
      "/system-users/groups",
    )
  })
})

test.describe("account defaults", () => {
  test("are one centred column whose heads name the file each writes", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, "/system-users/defaults")
    await expect(page.locator("[data-slot='host-identity']")).toContainText(
      "passwords never expire",
    )
    const sections = page.locator("[data-slot='setting']")
    await expect(sections.filter({ hasText: "New accounts" })).toContainText("/etc/default/useradd")
    const passwords = sections.filter({ hasText: "Passwords" })
    await expect(passwords).toContainText("/etc/login.defs")
    await expect(passwords).toContainText("/etc/security/pwquality.conf")
    await expect(page.locator("[data-slot='skel']")).toContainText(".bashrc")
    await expect(page.getByRole("link", { name: "/etc/skel" })).toHaveAttribute(
      "href",
      "/files?path=%2Fetc%2Fskel",
    )
    // No Save of its own, and no sentence under a field.
    await expect(page.getByRole("button", { name: "Save defaults" })).toHaveCount(0)
    await expect(page.getByText("Empty is forever", { exact: false })).toHaveCount(0)

    const form = page.getByRole("form", { name: "Account defaults" })
    await expectSettingsColumn(form, page.locator("[data-slot=page]"))
  })

  test("save together, from the one bar, what they always sent", async ({ page }) => {
    await open(page, "/system-users/defaults")
    await expect(saveBar(page)).toHaveCount(0)
    await expect(page.getByLabel("Last for")).toHaveValue("")
    await page.getByLabel("Last for").fill("180")
    // An empty grace period still means no deadline while maximum age is numeric.
    await expect(page.getByLabel("Grace after a password expires")).toHaveValue("")
    await page.getByRole("radio", { name: "3", exact: true }).click()
    await expect(saveBar(page)).toHaveCount(1)
    await expect(saveBar(page).getByRole("button", { name: /Save/ })).toHaveCount(1)
    await expect(saveBar(page)).toContainText("2 unsaved changes")
    const sent = write(page, (r) => r.url().endsWith("/system-accounts/defaults"))
    await saveBar(page).getByRole("button", { name: /Save/ }).click()
    const request = await sent
    expect(request.method()).toBe("PUT")
    expect(request.postDataJSON()).toEqual({
      shell: "/bin/bash",
      passwordMaxDays: 180,
      passwordMinDays: 0,
      passwordWarnDays: 7,
      inactiveDays: -1,
      minLength: 8,
      minClasses: 3,
    })
  })

  test("an emptied length holds the save rather than sending 0", async ({ page }) => {
    await open(page, "/system-users/defaults")
    await page.getByLabel("Shortest allowed").fill("")
    await expect(page.getByText("Between 6 and 128 characters.")).toBeVisible()
    await expect(saveBar(page).getByRole("button", { name: /Save/ })).toBeDisabled()
    await saveBar(page).getByRole("button", { name: "Discard" }).click()
    await expect(page.getByLabel("Shortest allowed")).toHaveValue("8")
  })

  test("the form is where it will be while the defaults are read", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await mockSystemUsers(page)
    const release = await hold(page, "/system-accounts/defaults")
    await page.goto("/system-users/defaults")
    const line = page.locator("[data-slot='host-identity']")
    const passwords = page.getByRole("heading", { name: "Passwords" })
    const box3 = page.getByLabel("Warn before expiry")
    await expect(box3).toBeDisabled()
    await risen(page)
    const before = { line: await box(line), head: await box(passwords), field: await box(box3) }
    release()
    await expect(box3).toBeEnabled()
    await expect(box3).toHaveValue("7")
    await risen(page)
    const after = { line: await box(line), head: await box(passwords), field: await box(box3) }
    expect(Math.abs(after.line.y - before.line.y)).toBeLessThan(1)
    expect(Math.abs(after.head.y - before.head.y)).toBeLessThan(1)
    expect(Math.abs(after.field.y - before.field.y)).toBeLessThan(1)
  })

  test("the operator's own templates are one line each, with the one thing to do", async ({
    page,
  }) => {
    await mockSystemUsers(page)
    const own = [
      {
        id: "contractor",
        name: "Contractor",
        builtin: false,
        shell: "/bin/bash",
        groups: ["developers"],
        sudo: "none",
        system: false,
        noHome: false,
      },
      {
        id: "ci",
        name: "CI runner",
        builtin: false,
        shell: "/bin/sh",
        groups: [],
        sudo: "none",
        system: false,
        noHome: false,
      },
    ]
    await answer(page, "/system-accounts/templates", own)
    await page.goto("/system-users/defaults")
    const rows = page.locator("[data-slot='templates'] > li")
    await expect(rows).toHaveCount(2)
    await expectOneHeight(rows)
    await page.getByRole("button", { name: "Remove Contractor" }).click()
    const sent = write(page, (r) => r.url().endsWith("/system-accounts/templates"))
    await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click()
    expect((await sent).postDataJSON()).toEqual([own[1]])
  })
})

test.describe("without the administrator's role", () => {
  for (const path of [
    "/system-users",
    "/system-users/user/ion",
    "/system-users/new",
    "/system-users/groups",
    "/system-users/groups/docker",
    "/system-users/defaults",
  ]) {
    test(`${path} is a closed door, not a page of controls that fail`, async ({ page }) => {
      await mockSystemUsers(page)
      await answer(page, "/auth/session", readOnly)
      for (const read of [
        "/system-users/",
        "/system-accounts/groups",
        "/system-accounts/defaults",
      ]) {
        await answer(page, read, refused, 403)
      }
      await page.goto(path)
      await page.waitForLoadState("networkidle")
      const door = page.locator("[data-slot='empty-state']")
      await expect(door).toContainText("The host's accounts are an administrator's to read")
      await expect(door.getByRole("link", { name: "Back to the overview" })).toBeVisible()
      await expect(page.locator("[data-slot='error-state']")).toHaveCount(0)
      const main = page.locator("[data-slot='page']")
      await expect(main.getByRole("button")).toHaveCount(0)
      await expect(main.getByRole("textbox")).toHaveCount(0)
      await expect(main.getByRole("switch")).toHaveCount(0)
      await expect(main.getByRole("checkbox")).toHaveCount(0)
    })
  }

  test("a refusal that arrives on the read itself is the same door", async ({ page }) => {
    // The session still says administrator; the server has since changed its mind.
    await mockSystemUsers(page)
    await answer(page, "/system-users/", refused, 403)
    await page.goto("/system-users")
    await expect(page.locator("[data-slot='empty-state']")).toContainText(
      "The host's accounts are an administrator's to read",
    )
    await expect(page.locator("[data-slot='error-state']")).toHaveCount(0)
  })
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("an account's readings are under its name, none of them cut off", async ({ page }) => {
    await open(page, "/system-users")
    await expect(page.getByRole("columnheader")).toHaveCount(0)
    const ion = cards(page).filter({ hasText: "uid 1002" })
    await ion.scrollIntoViewIfNeeded()
    await expect(ion).toContainText("Asks for password")
    await expect(ion.getByText("Asks for password")).toBeInViewport()
    await expect(ion.locator("img[src='/logos/docker.svg']")).toBeInViewport()
    for (const slot of ["account-sign-in", "account-root"]) {
      const cut = await ion
        .locator(`[data-slot='${slot}']`)
        .evaluate((el) => el.scrollWidth > el.clientWidth + 1)
      expect(cut, `${slot} is cut off`).toBe(false)
    }
  })

  test("large text leaves key actions and the route to root independently tappable", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 780 })
    await open(page, "/system-users/user/deploy")
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%"
    })

    const menu = keyRows(page).getByRole("button", { name: "More for github-actions" })
    const route = rowsIn(page, "Root access").getByRole("button", { name: "Through docker" })
    for (const control of [
      passwordRow(page).getByRole("button", { name: "Set password" }),
      menu,
      route,
    ]) {
      await control.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
      await expectPressBox(control)
      const { x, width } = await box(control)
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x + width).toBeLessThanOrEqual(320)
    }
    await expectTextFits(route)
    await route.tap()
    await expect(page.getByRole("dialog", { name: "Through docker" })).toContainText(
      "Root by another name",
    )
    await page.keyboard.press("Escape")
    await menu.tap()
    await expect(page.getByRole("menuitem", { name: "Copy public key" })).toBeVisible()
  })

  test("an account is one pane: its line, its views, no column of siblings", async ({ page }) => {
    await open(page, "/system-users/user/ion")
    await expect(page.locator("[data-slot='account-rail']")).toBeHidden()
    await expect(page.getByRole("button", { name: "Next account" })).toHaveCount(0)
    await openPageViews(page)
    await expect(page.getByRole("tab", { name: "History" })).toBeInViewport()
    await choosePageView(page, "Settings")
    await page.getByLabel("Full name").fill("Ion P.")
    await expect(saveBar(page)).toBeInViewport()
  })

  test("a group is one pane, with what it gives in words", async ({ page }) => {
    await open(page, "/system-users/groups/sudo")
    await expect(page.locator("[data-slot='group-rail']")).toBeHidden()
    const gives = page.getByRole("region", { name: "What it gives" })
    await expect(gives.getByText("Root, asks for a password")).toBeVisible()
    const members = page.getByRole("list", { name: "Members" })
    await expectOneHeight(members.getByRole("listitem"))
    await members.getByRole("link", { name: "Open zoro" }).tap()
    await expect(page).toHaveURL(/\/system-users\/user\/zoro$/)
  })

  test("sign-in, root access and the SSH key stay inside a narrow account form", async ({
    page,
  }) => {
    await open(page, "/system-users/new")
    const panel = page.locator("[data-slot=flow-panel]")
    const choices = panel.locator("[data-slot=toggle-group-item]")
    await expect(choices).toHaveCount(7)
    for (const width of [390, 360, 320]) {
      await page.setViewportSize({ width, height: 844 })
      await risen(page)
      // The panel clips overflow, so the page width alone cannot catch a lost choice.
      const username = await box(page.getByLabel("Username", { exact: true }))
      const key = await box(page.getByLabel("SSH public key"))
      expect(key.x).toBeCloseTo(username.x, 0)
      expect(key.width).toBeCloseTo(username.width, 0)
      const clipped = await choices.evaluateAll(
        (items, { x, width }) =>
          items
            .filter((item) => {
              const rect = item.getBoundingClientRect()
              return (
                rect.left < x - 1 ||
                rect.right > x + width + 1 ||
                item.scrollWidth > item.clientWidth + 1
              )
            })
            .map((item) => item.textContent),
        username,
      )
      expect(clipped, "Every choice fits at " + width).toEqual([])
    }
    for (const name of [/^Nobody/, /^No password$/]) {
      const choice = panel.getByRole("radio", { name })
      await choice.tap()
      await expect(choice).toBeChecked()
    }
  })

  test("large text keeps role names whole and gives access rules their own line", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 780 })
    await open(page, "/system-users/new")
    const group = page.getByRole("radiogroup", { name: "Account type" })
    const option = group.getByRole("radio", { name: "Administrator", exact: true })
    const title = option.getByText("Administrator", { exact: true })
    const hint = option.getByText("Root access with a password", { exact: true })
    await risen(page)
    for (const scale of [150, 200]) {
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}%`
      }, scale)
      await option.scrollIntoViewIfNeeded()
      await expectTextFits(title)
      await expectTextFits(hint)
      const name = (await title.boundingBox())!
      const detail = (await hint.boundingBox())!
      expect(name.height).toBeLessThanOrEqual((20 * scale) / 100 + 1)
      expect(detail.x).toBeLessThan(name.x)
      expect(detail.y).toBeGreaterThanOrEqual(name.y + name.height)
    }
    await hint.tap()
    await expect(option).toBeChecked()
  })

  test("the five account types form one column with every access rule readable", async ({
    page,
  }) => {
    await open(page, "/system-users/new")
    const types = page.getByRole("radiogroup", { name: "Account type" })
    const options = types.getByRole("radio")
    await expect(options).toHaveCount(5)
    await risen(page)
    const cards = types.locator("[data-slot=choice-card]")
    const left = await cards.evaluateAll((all) =>
      all.map((card) => Math.round(card.getBoundingClientRect().left)),
    )
    expect(new Set(left).size).toBe(1)
    const hints = cards.locator("[id]")
    await expect(hints).toHaveCount(5)
    for (const [name, detail] of [
      ["Person", "Sign-in without root access"],
      ["Administrator", "Root access with a password"],
      ["Developer", "Docker grants root access"],
      ["Deploy bot", "CI key without root access"],
      ["Service", "No interactive sign-in"],
    ]) {
      await expect(types.getByRole("radio", { name, exact: true })).toHaveAccessibleDescription(
        detail,
      )
    }
    const height = (await types.boundingBox())!.height
    expect(height, "All five choices leave room for the first field").toBeLessThan(340)
    for (const text of [options, hints]) {
      expect(
        await text.evaluateAll((all) =>
          all.every(
            (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
          ),
        ),
      ).toBe(true)
    }
    const administrator = options.filter({ hasText: "Administrator" })
    // The explanation is part of the same touch target.
    await administrator.getByText("Root access with a password").tap()
    await expect(administrator).toBeChecked()
    await expect(page.getByRole("radio", { name: "Asks for password" })).toBeChecked()
  })

  test("a group's reach takes the line under its name", async ({ page }) => {
    await open(page, "/system-users/groups")
    const docker = cards(page).filter({ hasText: "docker" })
    await expect(docker.getByText("Root by another name")).toBeInViewport()
    await expect(docker.locator("[data-slot='group-gives']")).toHaveCount(0)
  })

  for (const path of [
    "/system-users",
    "/system-users/user/ion",
    "/system-users/user/ion?tab=settings",
    "/system-users/user/ion?tab=history",
    "/system-users/new",
    "/system-users/groups",
    "/system-users/groups/docker",
    "/system-users/groups/developers?tab=members",
    "/system-users/groups/developers?tab=settings",
    "/system-users/defaults",
  ]) {
    test(`${path} does not scroll sideways`, async ({ page }) => {
      await open(page, path)
      expect(await noSidewaysScroll(page)).toBe(false)
    })
  }
})
