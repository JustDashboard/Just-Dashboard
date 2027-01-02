import { expect, test, type Locator } from "@playwright/test"
import { mockPanel, open } from "./git-panel-fixture"
import { expectPhoneScreen } from "./phone-screen"

/**
 * The workspace as it was complained about: a description whose pictures were
 * the word "image", a history of initials for people GitHub has faces for, and
 * a phone that got three short scrolling boxes inside a fourth.
 */
const address = "/git?repo=%2Fsrv%2Fjust-dashboard"

const pictureOf = (within: Locator, part: string) =>
  within.locator(`img[src*="${encodeURIComponent(part)}"]`)

test.describe("a pull request's media", () => {
  test.use({ viewport: { width: 1440, height: 1000 } })

  test("pictures are drawn through this server, folds and all, and enlarge", async ({ page }) => {
    const seen = await mockPanel(page)
    await page.goto(`${address}&pull=411`)
    const preview = page.locator("[data-slot='git-preview']")
    await expect(preview.getByRole("heading", { name: "What it is" })).toBeVisible()

    const band = preview.getByRole("img", { name: "The Docker overview's band" })
    await expect(band).toBeVisible()
    expect(await band.getAttribute("src")).toMatch(/^\/api\/v1\/git\/github\/media\?url=/)

    // HTML in the description is what it means, not the words of its tags.
    await expect(preview.getByText("<code>")).toHaveCount(0)
    await expect(preview.locator("summary code").first()).toHaveText("/docker")
    await expect(pictureOf(preview, "after-docker.png").first()).toBeVisible()

    // A closed fold fetches nothing until it opens.
    const closed = preview.locator("details").nth(1)
    await expect(closed).not.toHaveAttribute("open", "")
    await closed.locator("summary").click()
    await expect(closed.locator("img").first()).toBeVisible()

    // A picture from anywhere else never reaches the browser's image loader.
    await expect(preview.getByRole("link", { name: "a tracker" })).toHaveAttribute(
      "href",
      "https://tracker.example/pixel.png",
    )
    expect(seen.some((path) => path.includes("tracker.example"))).toBe(false)
    await expect(page.locator('img[src*="tracker.example"]')).toHaveCount(0)

    await preview.getByRole("button", { name: "Enlarge The Docker overview's band" }).click()
    const box = page.getByRole("dialog")
    await expect(box).toContainText("1 of 3")
    await page.keyboard.press("ArrowRight")
    await expect(box).toContainText("2 of 3")
    await box.getByRole("button", { name: "Close" }).click()
    await expect(box).toHaveCount(0)
  })
})

test.describe("a pull request's recordings", () => {
  test.use({ viewport: { width: 1440, height: 1000 } })

  test("the lightbox steps through pictures, not the recordings beside them", async ({ page }) => {
    const shot = "https://github.com/user-attachments/assets/1d2c-screenshot"
    const recording = "https://github.com/user-attachments/assets/7e8f-recording"
    const clip = "https://github.com/user-attachments/assets/clip.mp4"
    const second =
      "https://raw.githubusercontent.com/JustDashboard/Just-Dashboard/0dc98260/after.png"
    // An upload's address does not say what it is: the recording is not a picture.
    await mockPanel(page, async (url) =>
      url.includes("recording") || url.includes("clip") ? Buffer.from("not a picture") : undefined,
    )
    const described = {
      ...open[0],
      body: `A screenshot beside a recording.\n\n![The new band](${shot})\n\n![](${recording})\n\n<video src="${clip}"></video>\n\n![After](${second})\n`,
    }
    await page.route("**/api/v1/git/github/pulls**", async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.endsWith("/pulls/411")) return route.fulfill({ json: described })
      if (url.pathname.endsWith("/pulls") && url.searchParams.get("state") === "open")
        return route.fulfill({ json: [described, ...open.slice(1)] })
      return route.fallback()
    })
    await page.goto(`${address}&pull=411`)
    const preview = page.locator("[data-slot='git-preview']")
    await expect(preview.getByRole("img", { name: "After" })).toBeVisible()
    // The recordings are not offered as pictures on the page either.
    await expect(preview.getByRole("button", { name: /^Enlarge/ })).toHaveCount(2)

    await preview.getByRole("button", { name: "Enlarge The new band" }).click()
    const box = page.getByRole("dialog")
    await expect(box).toContainText("1 of 2")
    await page.keyboard.press("ArrowRight")
    await expect(box).toContainText("2 of 2")
    await expect(box.getByRole("img", { name: "After" })).toBeVisible()
    await expect(box.getByText("This image could not be opened.")).toHaveCount(0)
  })

  test("the lightbox still steps to a picture the page has not loaded yet", async ({ page }) => {
    const shot = "https://github.com/user-attachments/assets/1d2c-screenshot"
    const folded =
      "https://raw.githubusercontent.com/JustDashboard/Just-Dashboard/0dc98260/before.png"
    const far = "https://github.com/user-attachments/assets/9a0b-far-below"
    await mockPanel(page)
    // A picture in a closed fold, and one far below the first: neither is
    // fetched until it is opened or scrolled to.
    const filler = Array.from({ length: 120 }, (_, i) => `Paragraph ${i + 1} of the notes.`)
    const described = {
      ...open[0],
      body: `![The new band](${shot})\n\n<details><summary>Before</summary>\n\n![Before](${folded})\n\n</details>\n\n${filler.join("\n\n")}\n\n![Far below](${far})\n`,
    }
    await page.route("**/api/v1/git/github/pulls**", async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.endsWith("/pulls/411")) return route.fulfill({ json: described })
      if (url.pathname.endsWith("/pulls") && url.searchParams.get("state") === "open")
        return route.fulfill({ json: [described, ...open.slice(1)] })
      return route.fallback()
    })
    await page.goto(`${address}&pull=411`)
    const preview = page.locator("[data-slot='git-preview']")
    await expect(preview.getByRole("img", { name: "The new band" })).toBeVisible()

    await preview.getByRole("button", { name: "Enlarge The new band" }).click()
    const box = page.getByRole("dialog")
    await expect(box).toContainText("1 of 3")
    await page.keyboard.press("ArrowRight")
    await expect(box).toContainText("2 of 3")
    await expect(box.getByRole("img", { name: "Before" })).toBeVisible()
    await page.keyboard.press("ArrowRight")
    await expect(box).toContainText("3 of 3")
    await expect(box.getByRole("img", { name: "Far below" })).toBeVisible()
  })
})

test.describe("the lists", () => {
  test.use({ viewport: { width: 1440, height: 1000 } })

  test("a commit carries its author's GitHub face when GitHub knows them", async ({ page }) => {
    await mockPanel(page)
    await page.goto(address)
    await page.getByRole("tab", { name: "History", exact: true }).click()
    await expect(page.getByRole("button", { name: /Release 0.8.4/ })).toBeVisible()
    // The merges name what they merged, with GitHub's sentence kept for hover.
    const merge = page.getByTitle("Merge pull request #409 from JustDashboard/patch/0.8.4")
    await expect(merge).toHaveText("Merged #409 from patch/0.8.4")
    await expect(page.locator('img[src*="account=operator"]').first()).toBeVisible()
    await expect(page.getByText("Mira Stone")).toBeVisible()
    await expect(page.locator('img[src*="account=Mira"]')).toHaveCount(0)
  })

  test("a row says only what is not the expected answer", async ({ page }) => {
    await mockPanel(page)
    await page.goto(address)
    await page.getByRole("tab", { name: "GitHub" }).click()
    const list = page.locator("[data-pull]")
    await expect(list).toHaveCount(3)
    const feature = list.filter({ hasText: "Replace the rows" })
    // Not into the default branch, so it says where.
    await expect(feature).toContainText("→ patch/0.8.5")
    const fix = list.filter({ hasText: "Fix the sign-in" })
    await expect(fix).not.toContainText("→ main")
    await expect(fix).not.toContainText("fix/redirect")
    await expect(fix.getByText("changes requested")).toBeVisible()
  })
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("the Git file tree links to the repository in Files", async ({ page }) => {
    await mockPanel(page)
    await page.route("**/api/v1/files/trash/check?*", (route) =>
      route.fulfill({ json: { available: false, reason: "the mount has no trash folder" } }),
    )
    await page.goto(address)
    const bar = page.getByRole("navigation", { name: "Repository" })
    await bar.getByRole("button", { name: "Files" }).tap()
    const path = "/srv/just-dashboard/README.md"
    const row = page.locator(`[data-entry-path="${path}"]`)
    await row.getByRole("button", { name: "Delete", exact: true }).tap()
    const question = page.getByRole("dialog", { name: "Delete README.md permanently" })
    await expect(question).toContainText(path)
    await expect(question).toContainText("the mount has no trash folder")
    await expect(question.getByRole("button", { name: "Cancel", exact: true })).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(question).toHaveCount(0)
    await expect(row).toBeVisible()
    await page.getByRole("button", { name: "More for this folder" }).tap()
    const link = page.getByRole("menuitem", { name: "Open in Files" })
    await expect(link).toBeInViewport({ ratio: 1 })
    await expect(link).toHaveAttribute("href", "/files?path=%2Fsrv%2Fjust-dashboard")
  })

  test("the GitHub account setup action is reachable by keyboard on a phone", async ({ page }) => {
    await mockPanel(page)
    const requests: string[] = []
    await page.route("**/api/v1/git/github/**", (route) => {
      const url = new URL(route.request().url())
      if (url.pathname === "/api/v1/git/github/auth/configure") {
        requests.push(route.request().method())
        return route.fulfill({ json: {} })
      }
      if (url.pathname === "/api/v1/git/github/") {
        return route.fulfill({
          json: {
            available: true,
            account: { loggedIn: true, login: "operator", gitConfigured: requests.length > 0 },
          },
        })
      }
      return route.fallback()
    })
    await page.goto(address)
    const trigger = page
      .locator('button[aria-haspopup="menu"]')
      .filter({
        has: page.locator('img[src*="account=operator"]'),
      })
      .first()
    await trigger.press("Enter")
    const menu = page.getByRole("menu").filter({ hasText: "Use this account for git" })
    await expectPhoneScreen(menu, "destinations", 390, 844)
    const use = menu.getByRole("menuitem", { name: "Use this account for git" })
    await page.keyboard.press("Home")
    await expect(menu.getByRole("menuitem", { name: "Back", exact: true })).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(use).toBeFocused()
    expect(requests).toEqual([])
    await page.keyboard.press("Enter")
    await expect(use).toHaveCount(0)
    await expect(page.getByRole("menu")).toContainText("git ready")
    expect(requests).toEqual(["POST"])
  })

  test("one pane at a time, the whole screen, with every list on the bar", async ({ page }) => {
    await mockPanel(page)
    await page.goto(address)
    const bar = page.getByRole("navigation", { name: "Repository" })
    const message = page.getByPlaceholder(/message|describe/i).first()

    // The commit box is on screen without scrolling anything.
    await expect(message).toBeInViewport()
    for (const name of ["Changes", "History", "Branches", "GitHub", "Files"]) {
      await expect(bar.getByRole("button", { name, exact: true })).toBeVisible()
    }
    const box = await bar.boundingBox()
    expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBe(844)
    // The shared bar (`phone-panes.tsx`) is the one this page drew by hand:
    // five stops of one width, 56px under a hairline.
    expect(Math.round(box?.height ?? 0)).toBe(57)
    const stops = await bar
      .getByRole("button")
      .evaluateAll((tabs) => tabs.map((tab) => Math.round(tab.getBoundingClientRect().width)))
    expect(stops).toEqual([78, 78, 78, 78, 78])
    await expect(page.locator("html")).toHaveJSProperty("scrollWidth", 390)

    await bar.getByRole("button", { name: "Files" }).click()
    await expect(page.getByText("README.md")).toBeVisible()
    await expect(message).toBeHidden()

    await bar.getByRole("button", { name: "History" }).click()
    await expect(page.getByText("README.md")).toBeHidden()

    await bar.getByRole("button", { name: "GitHub" }).click()
    await page.locator("[data-pull='411'] button[aria-pressed]").click()
    const heading = page.getByRole("heading", { name: "What it is" })
    await expect(heading).toBeVisible()
    await expect(page.getByRole("button", { name: "Merge" })).toBeVisible()

    // The page opened from a list owns the screen, and back returns to the list.
    await expect(bar).toBeHidden()
    await expect(page.getByRole("button", { name: "Back to repositories" })).toBeHidden()
    await expect(page.locator("html")).toHaveJSProperty("scrollWidth", 390)
    await page.getByRole("button", { name: "Back to the list" }).click()
    await expect(heading).toBeHidden()
    await expect(bar).toBeVisible()
    await expect(page.locator("[data-pull='411']")).toBeVisible()
  })

  test("the graph, which has no column of its own, is in the menu", async ({ page }) => {
    await mockPanel(page)
    await page.goto(address)
    await page.getByRole("button", { name: "More git actions" }).click()
    await page.getByRole("menuitem", { name: "Branch graph" }).click()
    await expect(page.getByRole("navigation", { name: "Repository" })).toBeHidden()
  })
})
