import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { mockContainerPage, N8N } from "./container-page-fixture"
import { expectPressBox, expectPressBoxes } from "./press-box"
import { expectPhoneScreen } from "./phone-screen"
import { mockWorkbench } from "./workbench-fixture"

/**
 * The terminal's companion column is Files and Git: the second tab is the
 * repository the shell is in — its diff first, then switching branch and
 * checking out a pull request — with the Git page one link away. And every
 * session and window says what it is running, as that program's own mark.
 */

test("a browser that had the Diff tab open lands on Git, which opens on the diff", async ({
  page,
}) => {
  // The old tab's name, as a browser that used it last has it stored.
  await mockWorkbench(page, "diff")
  await page.goto("/terminal")
  const git = page.getByRole("button", { name: /^Git/ })
  await expect(git).toHaveAttribute("aria-current", "page")
  await expect(page.getByRole("button", { name: /^Diff/ })).toHaveCount(0)
  const views = page.getByRole("group", { name: "Git view" })
  await expect(views.getByRole("button", { name: /^Changes/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )

  const files = page.getByRole("list", { name: "Changed files" })
  await expect(files.getByRole("listitem")).toHaveCount(4)
  await expect(page.getByText("4 files", { exact: true })).toBeVisible()
  await expect(page.getByText("+7", { exact: true })).toBeVisible()
  // Staged, unstaged, untracked and deleted all read as the work.
  await expect(files.getByText("+export function JobCard() {")).toBeVisible()
  await expect(files.getByText('+  git: "git.svg",')).toBeVisible()
  await expect(files.getByText("D", { exact: true })).toHaveClass(/text-destructive/)

  // A file folds away and back.
  const header = files.getByRole("button", { name: /product-logo\.tsx/ })
  await header.click()
  await expect(header).toHaveAttribute("aria-expanded", "false")
  await expect(files.getByText('+  git: "git.svg",')).toHaveCount(0)

  for (const view of ["Branches", "Pull requests"]) {
    await views.getByRole("button", { name: new RegExp(view) }).click()
    await expect(page.getByRole("button", { name: "On patch/0.7.0, switch branch" })).toBeVisible()
  }
  await views.getByRole("button", { name: /^Changes/ }).click()
  await expect(header).toHaveAttribute("aria-expanded", "false")
  await expect(files.getByText('+  git: "git.svg",')).toHaveCount(0)

  // Staging and committing stay on the Git page.
  await expect(page.getByRole("button", { name: /Commit/ })).toHaveCount(0)
  const open = page.getByRole("link", { name: "Open in Git" })
  await expectPressBox(open, 24)
  await expect(open).toHaveAttribute(
    "href",
    `/git?repo=${encodeURIComponent("/home/ubuntu/Just-Dashboard")}`,
  )
})

test("the Files and Git tabs split the column's strip between them", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockWorkbench(page, "files")
  await page.goto("/terminal")
  const files = page.getByRole("button", { name: "Files", exact: true })
  const git = page.getByRole("button", { name: /^Git/ })
  await expect(files).toHaveAttribute("aria-current", "page")
  const strip = await files.locator("xpath=..").boundingBox()
  const left = await files.boundingBox()
  const right = await git.boundingBox()
  expect(strip && left && right).toBeTruthy()
  expect(Math.abs(left!.width - right!.width)).toBeLessThanOrEqual(1)
  expect(left!.width + right!.width).toBeGreaterThanOrEqual(strip!.width - 2)
})

test("the terminal file tree links to its root and returns focus on Escape", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockWorkbench(page, "files")
  await page.goto("/terminal")
  const trigger = page.getByRole("button", { name: "More for this folder" })
  await trigger.press("ArrowDown")
  await expect(page.getByRole("menuitemcheckbox", { name: "Show hidden files" })).toBeFocused()
  await page.keyboard.press("End")
  const link = page.getByRole("menuitem", { name: "Open in Files" })
  await expect(link).toBeFocused()
  await expect(link).toHaveAttribute(
    "href",
    `/files?path=${encodeURIComponent("/home/ubuntu/Just-Dashboard")}`,
  )
  await page.keyboard.press("Escape")
  await expect(trigger).toBeFocused()
})

test("window tabs that do not fit scroll behind chevrons and edge fades, with no scrollbar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockWorkbench(page, "files")
  await page.route("**/api/v1/terminal/s1/windows", (route) =>
    route.fulfill({
      json: Array.from({ length: 9 }, (_, index) => ({
        id: `many-${index}`,
        name: `window ${index}`,
        title: `window ${index}`,
        index,
        cwd: "/home/ubuntu/Just-Dashboard",
      })),
    }),
  )
  await page.goto("/terminal")
  const strip = page.getByLabel("Terminal windows")
  await expect(strip.locator("[data-window]")).toHaveCount(9)
  expect(await strip.evaluate((el) => getComputedStyle(el).scrollbarWidth)).toBe("none")
  // Tabs shrink to a readable width before the strip scrolls.
  const tab = await strip.locator("[data-window]").first().boundingBox()
  expect(tab!.width).toBeGreaterThanOrEqual(127)

  const left = page.getByRole("button", { name: "Scroll tabs left" })
  const right = page.getByRole("button", { name: "Scroll tabs right" })
  await expect(strip).toHaveAttribute("data-overflow-end", "true")
  await expect(left).toBeDisabled()
  await expect(right).toBeEnabled()
  // New window stays in reach rather than scrolling away with the tabs.
  await expect(page.getByRole("button", { name: "New window", exact: true })).toBeInViewport()

  await right.click()
  await expect(strip).toHaveAttribute("data-overflow-start", "true")
  await expect(left).toBeEnabled()
  const scrolled = await strip.evaluate((el) => el.scrollLeft)
  expect(scrolled).toBeGreaterThan(0)

  // A vertical wheel scrolls the strip sideways.
  await strip.hover()
  await page.mouse.wheel(0, -2000)
  await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBe(0)
  await expect(left).toBeDisabled()
})

test("the branch is switched from the Git tab", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { mutations } = await mockWorkbench(page, "git")
  await page.goto("/terminal")
  await page.getByRole("button", { name: "On patch/0.7.0, switch branch" }).click()
  const views = page.getByRole("group", { name: "Git view" })
  await expect(views.getByRole("button", { name: "Branches" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  const local = page.getByRole("list", { name: "Local branches" })
  await expect(local.locator("[data-current]")).toHaveAttribute("data-branch", "patch/0.7.0")
  // The current branch, and one another worktree holds, offer no switch.
  await expect(
    local.locator('[data-branch="patch/0.7.0"]').getByRole("button", { name: "Switch" }),
  ).toHaveCount(0)
  await expect(local.locator('[data-branch="feat/backup-cards"]')).toContainText(
    "checked out in /home/ubuntu/Just-Dashboard-backups",
  )
  await expect(
    local.locator('[data-branch="feat/backup-cards"]').getByRole("button", { name: "Switch" }),
  ).toHaveCount(0)
  await toolsEvidence(page, "terminal-git-branches.png")

  await local.locator('[data-branch="main"]').getByRole("button", { name: "Switch" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/git/checkout")?.body)
    .toEqual({
      ref: "main",
    })
  await expect(page.getByText("Switched to main")).toBeVisible()

  // A remote branch with no local one is checked out as a tracking branch;
  // one that already has a local branch is reached through it.
  const remote = page.getByRole("list", { name: "Remote branches" })
  await expect(remote.locator("[data-branch]")).toHaveCount(1)
  await remote.getByRole("button", { name: "Check out" }).click()
  await expect
    .poll(() => mutations.filter((m) => m.path === "/git/checkout").at(-1)?.body)
    .toEqual({ ref: "origin/fix/terminal-paste", local: "fix/terminal-paste" })
})

test("an open pull request is checked out from the Git tab to try it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { mutations } = await mockWorkbench(page, "git")
  await page.goto("/terminal")
  const chip = page.getByRole("group", { name: "Git view" }).getByRole("button", {
    name: /^Pull requests/,
  })
  await expect(chip).toContainText("3")
  await chip.click()
  const list = page.getByRole("list", { name: "Open pull requests" })
  await expect(list.locator("[data-pull]")).toHaveCount(3)
  // The pull request whose branch the shell is on says so instead of offering itself.
  const current = list.locator('[data-pull="146"]')
  await expect(current).toContainText("checked out")
  await expect(current.getByRole("button", { name: "Check out" })).toHaveCount(0)
  await expect(list.locator('[data-pull="141"]')).toContainText("draft")
  // Git's own checks mark: the cross, with its word said to a screen reader.
  await expect(list.locator('[data-pull="141"]')).toContainText("checks failed")
  await toolsEvidence(page, "terminal-git-pull-requests.png")

  await list.locator('[data-pull="144"]').getByRole("button", { name: "Check out" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path.endsWith("/checkout"))?.path)
    .toBe("/git/github/pulls/144/checkout")
  expect(mutations.find((m) => m.path.endsWith("/checkout"))?.query).toBe(
    `path=${encodeURIComponent("/home/ubuntu/Just-Dashboard")}`,
  )
  expect(mutations.find((m) => m.path.endsWith("/checkout"))?.body).toEqual({
    repository: "https://github.com/JustDashboard/Just-Dashboard",
    base: "patch/0.7.0",
    headSha: "a".repeat(40),
  })
  await expect(page.getByText("Checked out #144")).toBeVisible()
})

test("Terminal distinguishes forks and revisions of the same branch", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { mutations } = await mockWorkbench(page, "git")
  const head = "patch/0.7.0"
  const revision = "a".repeat(40)
  const makePull = (number: number, owner: string, headSha = revision) => ({
    number,
    title: `Change from ${owner}`,
    url: `https://github.com/JustDashboard/Just-Dashboard/pull/${number}`,
    state: "open",
    base: "main",
    head,
    headSha,
    fork: true,
    headRepository: `${owner}/Just-Dashboard`,
  })
  await page.route("**/api/v1/git/github/pulls?*", (route) =>
    route.fulfill({
      json: [
        makePull(1, "other"),
        makePull(2, "operator"),
        makePull(3, "operator", revision.slice(0, 39) + "b"),
      ],
    }),
  )
  await page.route("**/api/v1/git/branches?*", (route) =>
    route.fulfill({
      json: [
        {
          name: head,
          current: true,
          head: "aaaaaaa",
          upstream: "origin/" + head,
          pushRemote: "personal",
        },
      ],
    }),
  )
  await page.goto("/terminal")
  await page
    .getByRole("group", { name: "Git view" })
    .getByRole("button", { name: /^Pull requests/ })
    .click()
  const list = page.getByRole("list", { name: "Open pull requests" })
  await expect(list.locator('[data-pull="2"]')).toContainText("checked out")
  await expect(list.getByText("checked out", { exact: true })).toHaveCount(1)
  await expect(
    list.locator('[data-pull="3"]').getByRole("button", { name: "Check out" }),
  ).toBeVisible()
  await list.locator('[data-pull="1"]').getByRole("button", { name: "Check out" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/git/github/pulls/1/checkout")?.body)
    .toEqual({
      repository: "https://github.com/JustDashboard/Just-Dashboard",
      base: "main",
      headSha: revision,
    })
})

function occupied(page: Page) {
  return page.evaluate(() =>
    Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue("--bottom-occupied"),
    ),
  )
}

for (const font of ["pending", "rejected"]) {
  test(`the terminal connects and Files accepts edits with the code font ${font}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockWorkbench(page, "files")
    await page.addInitScript(() => localStorage.setItem("jd.terminal.renderer", "dom"))
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    let requested = false
    await page.route("**/GeistMono-latin.*.woff2", async (route) => {
      requested = true
      if (font === "rejected") return route.abort()
      await held
      await route.continue()
    })
    await page.goto("/terminal", { waitUntil: "domcontentloaded" })
    const rows = page.locator(".xterm-rows:visible")
    const lines = page.locator(".monaco-editor .view-lines")
    try {
      // Only the socket sends this prompt.
      await expect(rows).toContainText("ubuntu@vps", { timeout: 15_000 })
      expect(requested).toBe(true)
      await page
        .getByRole("button", { name: /README\.md/ })
        .first()
        .click()
      await expect(lines).toBeVisible({ timeout: 15_000 })
      await lines.click()
      await page.keyboard.press("Control+End")
      await page.keyboard.insertText("Edited")
      await expect(lines).toContainText("Edited")
      await expect(page.getByText("Unsaved changes")).toBeVisible()
    } finally {
      release()
    }
    // Let a late response land. Neither grid may swap out its measured face.
    if (font === "pending") {
      const loaded = await page.evaluate(
        async () => (await document.fonts.load('13px "Geist Mono"')).length,
      )
      expect(loaded).toBeGreaterThan(0)
    }
    for (const grid of [rows, lines]) {
      await expect(grid).toHaveCSS("font-family", /monospace/)
      await expect(grid).not.toHaveCSS("font-family", /Geist Mono/)
    }
  })
}

test("an open file offers Save only once it has been changed, floating at its foot", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { mutations } = await mockWorkbench(page, "files")
  await page.goto("/terminal")
  await page
    .getByRole("button", { name: /README\.md/ })
    .first()
    .click()
  const editor = page.locator(".monaco-editor").last()
  await expect(editor).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0)

  await editor.click()
  await page.keyboard.press("Control+End")
  // One edit rather than a keystroke at a time: per-key typing races the
  // controlled editor's value on a loaded machine, which is not this test.
  await page.keyboard.insertText("Edited from the terminal.")
  const save = page.getByRole("button", { name: "Save" })
  await expect(save).toBeVisible()
  await expect(page.getByText("Unsaved changes")).toBeVisible()
  const bar = await save.boundingBox()
  const body = await editor.boundingBox()
  // At the foot of the text, not in the header above it.
  expect(bar!.y).toBeGreaterThan(body!.y + body!.height / 2)
  const actions = page.locator("[data-slot=terminal-file-actions]")
  // The dock clears the actual buttons, including the sheet's own bottom gutter.
  await expect.poll(() => occupied(page)).toBeCloseTo(900 - (await actions.boundingBox())!.y, 0)
  await toolsEvidence(page, "terminal-file-floating-save.png")

  await save.click()
  await expect
    .poll(
      () =>
        (mutations.find((m) => m.path === "/files/write")?.body as { content?: string })?.content,
    )
    .toContain("Edited from the terminal.")
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0)
  await expect.poll(() => occupied(page)).toBe(0)
})

for (const state of ["changed", "deleted"]) {
  test(`a terminal draft survives a checkout where its file was ${state}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const { mutations } = await mockWorkbench(page, "files")
    const writes: unknown[] = []
    await page.route("**/api/v1/files/write", (route) => {
      const body = route.request().postDataJSON()
      writes.push(body)
      const revision = state === "deleted" ? "" : "on-main"
      if (body.expectedRevision === undefined || body.expectedRevision === revision)
        return route.fulfill({ json: { revision: "overwritten" } })
      return route.fulfill({
        status: 409,
        json: { error: { code: "content_conflict", message: "Changed on disk" } },
      })
    })
    await page.goto("/terminal")
    await page
      .getByRole("button", { name: /README\.md/ })
      .first()
      .click()
    const editor = page.locator(".monaco-editor").last()
    await expect(editor).toBeVisible({ timeout: 15_000 })
    await editor.click()
    await page.keyboard.press("Control+End")
    await page.keyboard.insertText("Keep my patch")
    const save = page
      .locator("[data-slot=terminal-file-actions]")
      .getByRole("button", { name: "Save" })
    await expect(save).toBeVisible()
    await page.getByRole("button", { name: /^Git/ }).click()
    await page.getByRole("button", { name: "On patch/0.7.0, switch branch" }).click()
    await page.locator('[data-branch="main"]').getByRole("button", { name: "Switch" }).click()
    await expect(page.getByText("Switched to main")).toBeVisible()
    expect(mutations.find((m) => m.path === "/git/checkout")?.body).toEqual({ ref: "main" })
    await page.getByRole("button", { name: "Files", exact: true }).click()
    await save.click()
    await expect(page.getByRole("alert").filter({ hasText: "Your draft is kept" })).toBeVisible()
    await expect(editor).toContainText("Keep my patch")
    await expect(save).toBeEnabled()
    expect(writes).toEqual([
      {
        path: "/home/ubuntu/Just-Dashboard/README.md",
        content: expect.stringContaining("Keep my patch"),
        expectedRevision: "opened",
      },
    ])
  })
}

test("the terminal never writes an existing file without its revision", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { mutations } = await mockWorkbench(page, "files")
  await page.route("**/api/v1/files/read?*", (route) =>
    route.fulfill({ json: { content: "Before", language: "markdown", binary: false } }),
  )
  await page.goto("/terminal")
  await page
    .getByRole("button", { name: /README\.md/ })
    .first()
    .click()
  const editor = page.locator(".monaco-editor").last()
  await editor.click()
  await page.keyboard.insertText("Keep this")
  await page
    .locator("[data-slot=terminal-file-actions]")
    .getByRole("button", { name: "Save" })
    .click()
  await expect(page.getByText("Reopen the file to read its revision.")).toBeVisible()
  await expect(editor).toContainText("Keep this")
  expect(mutations.filter((m) => m.path === "/files/write")).toEqual([])
})

test("Terminal actions links the focused working folder and returns the keyboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockWorkbench(page, "files")
  await page.goto("/terminal")
  const trigger = page.getByRole("button", { name: "Terminal actions", exact: true })
  await expect(trigger).toBeEnabled()
  await trigger.press("ArrowDown")
  const menu = page.getByRole("menu")
  await expect(menu.getByText("Terminal actions", { exact: true })).toBeVisible()
  await expect(menu.getByRole("separator")).toHaveCount(1)
  const items = menu.getByRole("menuitem")
  await expect(items).toHaveText([
    "Copy selection",
    "Save scrollback",
    "Open working folder",
    "Keyboard shortcuts",
    "Clear screen",
  ])
  await expect(items.first()).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(items.nth(1)).toBeFocused()
  await page.keyboard.press("ArrowDown")
  const folder = menu.getByRole("menuitem", { name: "Open working folder" })
  await expect(folder).toBeFocused()
  await expect(folder).toHaveAttribute(
    "href",
    `/files?path=${encodeURIComponent("/home/ubuntu/Just-Dashboard")}`,
  )
  await page.keyboard.press("Escape")
  await expect(trigger).toBeFocused()
})

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("Git keeps the branch, views and file folds within separate touch targets", async ({
    page,
  }) => {
    await mockWorkbench(page, "files")
    await page.goto("/terminal")
    const bar = page.getByRole("navigation", { name: "Terminal" })
    await bar.getByRole("button", { name: "Git" }).tap()
    const branch = page.getByRole("button", { name: "On patch/0.7.0, switch branch" })
    const views = page.getByRole("group", { name: "Git view" })
    const pulls = views.getByRole("button", { name: /^Pull requests/ })
    const fold = page.getByRole("button", { name: "Fold every file", exact: true })
    const unfold = page.getByRole("button", { name: "Unfold every file" })
    const files = page.getByRole("list", { name: "Changed files" }).getByRole("button")
    await expect(files).toHaveCount(4)
    await expect(pulls).toContainText("3")
    await expectPressBox(branch)
    await expectPressBox(page.getByRole("link", { name: "Open in Git" }))
    await expect(views.getByRole("button")).toHaveCount(3)
    await expectPressBoxes(views.getByRole("button"))
    await expectPressBox(unfold)
    await expectPressBox(fold)

    // Once folded, every file heading sits directly beside another target.
    await fold.tap()
    await expect(files.first()).toHaveAttribute("aria-expanded", "false")
    await expectPressBoxes(files)
    await unfold.tap()
    await expect(files.first()).toHaveAttribute("aria-expanded", "true")
    await branch.tap()
    await expect(page.getByRole("list", { name: "Local branches" })).toBeVisible()
    await pulls.tap()
    await expect(page.getByRole("list", { name: "Open pull requests" })).toBeVisible()
  })

  test("landscape leaves the prompt and control keys above a short keyboard", async ({ page }) => {
    await mockWorkbench(page, "files")
    await page.goto("/terminal")
    const screen = page.locator(".xterm-screen:visible")
    const panes = page.getByRole("navigation", { name: "Terminal" })
    const header = page.locator("[data-slot=terminal-pane] > [data-slot=pane-header]")
    const keys = page.locator("[data-slot=control-keys]:visible")
    await expect(screen).toBeVisible()
    for (const viewport of [
      { width: 667, height: 375 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(viewport)
      await expect(panes).toBeVisible()
      await expect(header).toHaveCSS("height", "48px")
    }
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Object.defineProperties(viewport, {
        height: { configurable: true, value: 200 },
        offsetTop: { configurable: true, value: 40 },
      })
      viewport.dispatchEvent(new Event("resize"))
    })
    await expect(panes).toBeHidden()
    await expect(header).toHaveCSS("height", "48px")
    await expect(keys.getByRole("button", { name: "Esc", exact: true })).toBeInViewport({
      ratio: 1,
    })
    const row = (await keys.boundingBox())!
    expect(row.y + row.height).toBeLessThanOrEqual(240)
    await expect
      .poll(async () => {
        const grid = await screen.boundingBox()
        return grid && grid.y + grid.height <= row.y ? grid.height : 0
      })
      .toBeGreaterThan(48)
    await page.getByRole("button", { name: "Show the sessions rail" }).tap()
    await expect(page.getByLabel("Terminal sessions")).toBeVisible()
    await panes.getByRole("button", { name: "Terminal" }).tap()
    await expect(screen).toBeVisible()
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Reflect.deleteProperty(viewport, "height")
      Reflect.deleteProperty(viewport, "offsetTop")
      viewport.dispatchEvent(new Event("resize"))
    })
    await expect(panes).toBeVisible()
  })

  test("standalone terminal tools and search targets do not overlap", async ({ page }) => {
    await mockContainerPage(page)
    await page.goto(`/docker/containers/${N8N}?tab=shell`)
    await page.getByRole("button", { name: "Focus", exact: true }).tap()
    const shell = page.locator("[data-slot=shell-workbench]")
    const button = (name: string | RegExp) => shell.getByRole("button", { name, exact: true })
    const checkTargets = async (names: (string | RegExp)[]) => {
      const centres: { x: number; y: number }[] = []
      for (const name of names) {
        const control = button(name)
        await expect(control).toBeInViewport({ ratio: 1 })
        const box = (await control.boundingBox())!
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        for (const other of centres) {
          expect(
            Math.max(Math.abs(x - other.x), Math.abs(y - other.y)),
            String(name),
          ).toBeGreaterThanOrEqual(44)
        }
        centres.push({ x, y })
      }
    }
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 667, height: 375 },
    ]) {
      await page.setViewportSize(viewport)
      await checkTargets([
        /^Search scrollback/,
        "Send a saved command",
        "Terminal settings",
        "Terminal actions",
        "Fullscreen",
      ])
      const menu = page.getByRole("menu")
      await button("Send a saved command").tap()
      await expectPhoneScreen(menu, "destinations", viewport.width, viewport.height)
      await expect(menu.getByRole("menuitem", { name: /^Disk usage/ })).toContainText("df -h")
      await menu.getByRole("menuitem", { name: "Back", exact: true }).tap()
      await expect(menu).toHaveCount(0)
      await button("Terminal actions").tap()
      await expect(menu).not.toHaveAttribute("data-phone-screen", "destinations")
      await expect(menu.getByRole("menuitem")).toHaveText([
        "Copy selection",
        "Save scrollback",
        "Keyboard shortcuts",
        "Clear screen",
      ])
      await expect(menu.getByRole("menuitem", { name: "Clear screen" })).toBeInViewport({
        ratio: 1,
      })
      await page.keyboard.press("Escape")
      await expect(menu).toBeHidden()
      await button(/^Search scrollback/).tap()
      await checkTargets([
        "Match case",
        "Whole word",
        "Regular expression",
        "Previous match",
        "Next match",
        "Close search",
      ])
      await button("Match case").tap()
      await expect(button("Match case")).toHaveAttribute("aria-pressed", "true")
      await button("Match case").tap()
      await button("Close search").tap()
    }
  })

  test("a file draft clears the editor and releases its space when hidden", async ({ page }) => {
    await mockWorkbench(page, "files")
    await page.goto("/terminal")
    const panes = page.getByRole("navigation", { name: "Terminal" })
    const files = panes.getByRole("button", { name: "Files" })
    await files.tap()
    await page
      .getByRole("button", { name: /README\.md/ })
      .first()
      .tap()
    const editor = page.locator(".monaco-editor").last()
    await expect(editor).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole("separator", { name: "Files and git panel width" })).toBeHidden()
    await editor.click()
    await page.keyboard.press("Control+End")
    await page.keyboard.insertText("Draft")
    const actions = page.locator("[data-slot=terminal-file-actions]")
    await expect(actions).toBeVisible()
    await page.setViewportSize({ width: 390, height: 375 })
    const strip = (await actions.boundingBox())!
    expect(strip.y + strip.height).toBeLessThan(375)
    await expect
      .poll(() => editor.evaluate((el) => el.getBoundingClientRect().bottom))
      .toBeLessThanOrEqual(strip.y)
    await expect.poll(() => occupied(page)).toBeCloseTo(375 - strip.y, 0)
    // Only the visible part of the window shrinks. The bar keeps its size.
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Object.defineProperty(viewport, "height", { configurable: true, value: 330 })
      viewport.dispatchEvent(new Event("resize"))
    })
    await expect.poll(() => occupied(page)).toBeCloseTo(375 - strip.y + 45, 0)
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Reflect.deleteProperty(viewport, "height")
      viewport.dispatchEvent(new Event("resize"))
    })
    await expect.poll(() => occupied(page)).toBeCloseTo(375 - strip.y, 0)
    await panes.getByRole("button", { name: "Terminal" }).tap()
    await expect(actions).toBeHidden()
    await expect.poll(() => occupied(page)).toBe(0)
    await files.tap()
    await expect(actions).toBeVisible()
    await expect.poll(() => occupied(page)).toBeCloseTo(375 - strip.y, 0)
    await actions.getByRole("button", { name: "Discard" }).tap()
    await expect(actions).toHaveCount(0)
    await expect.poll(() => occupied(page)).toBe(0)
  })

  test("a draft stays on its file through diff, Git and the working shell", async ({ page }) => {
    const { mutations } = await mockWorkbench(page, "files")
    const path = "/home/ubuntu/Just-Dashboard"
    await page.route("**/api/v1/git/status?*", (route) =>
      route.fulfill({
        json: {
          repo: { path, name: "Just-Dashboard", branch: "main", ahead: 0, behind: 0 },
          files: [
            {
              path: "README.md",
              index: " ",
              worktree: "M",
              label: "modified",
              staged: false,
              unstaged: true,
            },
          ],
        },
      }),
    )
    await page.route("**/api/v1/git/diff?*", (route) =>
      route.fulfill({
        json: {
          diff: "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-Old\n+On disk\n",
        },
      }),
    )
    await page.goto("/terminal")
    const bar = page.getByRole("navigation", { name: "Terminal" })
    const files = bar.getByRole("button", { name: "Files" })
    // Let the terminal mount before adding a same-document entry for browser Back.
    await expect(files).toBeVisible({ timeout: 15_000 })
    await page.evaluate(() => history.pushState(null, "", "#in-place"))
    await files.tap()
    const readme = page.getByRole("button", { name: /README\.md/ }).first()
    await readme.tap()
    const editor = page.locator(".monaco-editor").last()
    await expect(editor).toBeVisible({ timeout: 15_000 })
    await editor.click()
    await page.keyboard.press("Control+End")
    await page.keyboard.insertText("Keep this draft")
    const dirty = page.locator("[data-slot=terminal-file-actions]")
    await expect(dirty).toBeVisible()
    const diff = page.getByRole("button", { name: "Diff", exact: true })
    await diff.tap()
    await expect(page.getByText("+On disk", { exact: true })).toBeVisible()
    await page.evaluate(() => history.back())
    await expect(diff).toHaveAttribute("aria-pressed", "false")
    await expect(page).toHaveURL(/#in-place$/)
    await expect(dirty).toBeVisible()
    await diff.tap()
    await expect(page.getByText("+On disk", { exact: true })).toBeVisible()
    await diff.press("Escape")
    await expect(dirty).toBeVisible()
    await bar.getByRole("button", { name: "Git" }).tap()
    await expect(page.getByRole("group", { name: "Git view" })).toBeVisible()
    await bar.getByRole("button", { name: "Terminal" }).tap()
    await expect(page.locator(".xterm-helper-textarea:visible")).toBeFocused()
    // Files stays mounted to keep the draft. Its Back step only belongs to the visible pane.
    await page.evaluate(() => history.pushState(null, "", "#working-shell"))
    await expect(dirty).toBeHidden()
    await page.evaluate(() => history.back())
    await expect(page).toHaveURL(/#in-place$/)
    await expect(page.getByRole("alertdialog")).toHaveCount(0)
    await files.tap()
    await expect(dirty).toBeVisible()
    const close = diff.locator("..").getByRole("button", { name: "Close", exact: true })
    await close.focus()
    await page.evaluate(() => history.back())
    const guard = page.getByRole("alertdialog", { name: "Discard unsaved changes?" })
    await expect(page).toHaveURL(/#in-place$/)
    await expect(guard).toContainText(path + "/README.md")
    await expect(guard.getByRole("button", { name: "Cancel" })).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(close).toBeFocused()
    await expect(dirty).toBeVisible()
    await close.tap()
    await guard.getByRole("button", { name: "Discard changes" }).tap()
    await expect(readme).toBeVisible()
    await expect(dirty).toHaveCount(0)
    expect(mutations.filter((m) => m.path === "/files/write")).toEqual([])
  })

  test("an undo during a file save stays editable when the write lands", async ({ page }) => {
    await mockWorkbench(page, "files")
    await page.route("**/api/v1/files/read?*", (route) =>
      route.fulfill({
        json: { content: "Before", revision: "opened", language: "markdown", binary: false },
      }),
    )
    const writes: unknown[] = []
    let release!: () => void
    const pending = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/files/write", async (route) => {
      const { content, expectedRevision } = route.request().postDataJSON()
      writes.push({ content, expectedRevision })
      await pending
      await route.fulfill({ json: { revision: `saved-${writes.length}` } })
    })
    await page.goto("/terminal")
    const bar = page.getByRole("navigation", { name: "Terminal" })
    await bar.getByRole("button", { name: "Files" }).tap()
    await page
      .getByRole("button", { name: /README\.md/ })
      .first()
      .tap()
    const editor = page.locator(".monaco-editor").last()
    await expect(editor).toBeVisible({ timeout: 15_000 })
    await editor.click()
    await page.keyboard.press("Control+End")
    await page.keyboard.insertText("!")
    const actions = page.locator("[data-slot=terminal-file-actions]")
    const save = actions.getByRole("button", { name: "Save" })
    await save.tap()
    try {
      await expect.poll(() => writes).toEqual([{ content: "Before!", expectedRevision: "opened" }])
      await editor.click()
      await page.keyboard.press("Control+z")
      await expect(editor.locator(".view-lines")).toHaveText("Before")
    } finally {
      release()
    }
    await expect(save).toBeEnabled()
    await save.tap()
    await expect
      .poll(() => writes)
      .toEqual([
        { content: "Before!", expectedRevision: "opened" },
        { content: "Before", expectedRevision: "saved-1" },
      ])
    await expect(actions).toHaveCount(0)
  })

  test("fullscreen clears the phone edges and the keys follow a panned keyboard", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "the inset is emulated through Chromium's protocol")
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { top: 20, left: 12, right: 24, bottom: 34 },
    })
    // Exercise the fixed workspace used when native fullscreen is unavailable.
    await page.addInitScript(() => {
      Object.defineProperty(Element.prototype, "requestFullscreen", { value: undefined })
    })
    await mockWorkbench(page, "files")
    await page.goto("/terminal")
    const panes = page.getByRole("navigation", { name: "Terminal" })
    const keys = page.locator("[data-slot=control-keys]:visible")
    const header = page.locator("[data-slot=terminal-pane] > [data-slot=pane-header]")
    const edges = async () => {
      const head = (await header.boundingBox())!
      const foot = (await keys.boundingBox())!
      return [head.x, head.y, head.x + head.width, foot.y + foot.height].map(Math.round)
    }
    await expect(keys).toBeVisible()
    await expect.poll(async () => (await edges())[3]).toBe(844 - 34)
    await page.getByRole("button", { name: "Fullscreen", exact: true }).tap()
    await expect(panes).toBeHidden()
    await expect.poll(edges).toEqual([12, 20, 366, 810])
    // The fullscreen exit lives on the terminal. Another pane must have a
    // way back to it by touch, even when it was opened with a keyboard.
    for (const [shortcut, label] of [
      ["Control+Alt+j", "Files"],
      ["Control+Alt+b", "Sessions"],
    ]) {
      await page.keyboard.press(shortcut)
      await expect(panes.getByRole("button", { name: label })).toHaveAttribute(
        "aria-current",
        "page",
      )
      await panes.getByRole("button", { name: "Terminal" }).tap()
      await expect(panes).toBeHidden()
      await expect.poll(edges).toEqual([12, 20, 366, 810])
    }

    // The layout still has all 844px. Only part of it is visible, and it
    // moves again as the browser scrolls the focused input into view.
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Object.defineProperties(viewport, {
        height: { configurable: true, value: 375 },
        offsetTop: { configurable: true, value: 48 },
      })
      viewport.dispatchEvent(new Event("resize"))
    })
    await expect.poll(edges).toEqual([12, 48, 366, 423])
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Object.defineProperty(viewport, "offsetTop", { configurable: true, value: 96 })
      viewport.dispatchEvent(new Event("scroll"))
    })
    await expect.poll(edges).toEqual([12, 96, 366, 471])
    await page.getByRole("button", { name: /^Leave fullscreen/ }).tap()
    await expect(panes).toBeVisible()
    const bottom = async () => (await edges())[3]
    await expect.poll(bottom).toBe(471)
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Reflect.deleteProperty(viewport, "height")
      Reflect.deleteProperty(viewport, "offsetTop")
      viewport.dispatchEvent(new Event("resize"))
    })
    await expect.poll(bottom).toBe(844 - 34)
  })
})

async function toolsEvidence(page: Page, name: string) {
  const dir = process.env.JD_TERMINAL_EVIDENCE
  if (!dir) return
  await mkdir(dir, { recursive: true })
  await page.screenshot({ path: join(dir, name) })
}

test("each session and window is drawn as the program it is running", async ({ page }) => {
  await mockWorkbench(page, "files")
  await page.goto("/terminal")
  const rail = page.locator("[data-session]")
  await expect(
    rail.filter({ hasText: "claude" }).locator('img[src="/logos/claude.svg"]'),
  ).toBeVisible()
  await expect(
    rail.filter({ hasText: "node" }).locator('img[src="/logos/nodejs.svg"]'),
  ).toBeVisible()
  await expect(
    rail.filter({ hasText: "psql" }).locator('img[src="/logos/postgresql.svg"]'),
  ).toBeVisible()
  // A shell at its prompt is drawn as a terminal, as is a program with no mark of its own.
  await expect(
    rail.filter({ hasText: "bash" }).locator('img[src="/logos/terminal.svg"]'),
  ).toBeVisible()
  const tabs = page.getByLabel("Terminal windows")
  await expect(tabs.locator('img[src="/logos/neovim.svg"]')).toBeVisible()
  await expect(tabs.locator('img[src="/logos/terminal.svg"]')).toHaveCount(1)
})

test("the terminal keeps room for typing when its side columns take turns", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 })
  await mockWorkbench(page, "files")
  await page.goto("/terminal")
  const main = page.locator("[data-slot=terminal-pane]")
  const rail = page.getByLabel("Terminal sessions")
  const tools = page.getByRole("separator", { name: "Files and git panel width" })
  await expect(rail).toBeVisible()
  await expect(tools).toBeHidden()
  expect((await main.boundingBox())!.width).toBeGreaterThanOrEqual(360)
  await page.getByRole("button", { name: "Show files & git" }).click()
  await expect(tools).toBeVisible()
  await expect(rail).toBeHidden()
  expect((await main.boundingBox())!.width).toBeGreaterThanOrEqual(360)
  await page.setViewportSize({ width: 1024, height: 900 })
  await expect(rail).toBeVisible()
  await expect(tools).toBeVisible()
  expect((await main.boundingBox())!.width).toBeGreaterThanOrEqual(360)
})

test("the rail, emulator and companion strips end on one rule, and only the emulator's strip toggles the panels", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockWorkbench(page, "files")
  await page.goto("/terminal")
  const hideRail = page.getByRole("button", { name: "Hide the sessions rail" })
  const hideTools = page.getByRole("button", { name: "Hide files & git" })
  await expect(hideRail).toBeVisible()
  await expect(hideTools).toBeVisible()

  const bottoms = await page.evaluate(() => {
    const bottom = (el: Element | null | undefined) => el?.getBoundingClientRect().bottom
    const rail = document.querySelector('[aria-label="Terminal sessions"] [data-slot=pane-header]')
    const emulator = document
      .querySelector('[aria-label="Hide the sessions rail"]')
      ?.closest("[data-slot=pane-header]")
    const tools = [...document.querySelectorAll("[data-slot=pane-header]")].find((el) =>
      el.textContent?.startsWith("Files"),
    )
    return [bottom(rail), bottom(emulator), bottom(tools)]
  })
  expect(bottoms[0]).toBeDefined()
  expect(new Set(bottoms).size).toBe(1)

  // The companion column carries no second copy of its own toggle.
  await expect(page.getByRole("button", { name: "Hide this panel" })).toHaveCount(0)
  await hideTools.click()
  await expect(page.getByRole("button", { name: "Show files & git" })).toBeVisible()
})

// On a phone the bar's last two stops are the column's two halves, and the
// column's own strip is not drawn. The column is drawn from the first look at
// either: a phone that never opens it reads no folder and asks git nothing.
test("on a phone Files and Git are stops on the bar, with the changed files counted on Git", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const asked: string[] = []
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    // The column's own reads: the repository and the folder under the shell.
    if (path.includes("/api/v1/git/") || path.endsWith("/api/v1/files/list")) asked.push(path)
  })
  await mockWorkbench(page, "files")
  await page.goto("/terminal")
  const bar = page.getByRole("navigation", { name: "Terminal" })
  const git = bar.getByRole("button", { name: "Git" })
  await expect(bar.getByRole("button", { name: "Terminal" })).toHaveAttribute(
    "aria-current",
    "page",
  )
  await expect(page.locator(".xterm-screen:visible")).toHaveCount(1)
  // Fixed wait for a non-event: nothing is asked of git before Git is chosen.
  await page.waitForTimeout(500)
  expect(asked).toEqual([])
  await expect(git).not.toHaveAttribute("aria-description")

  await git.click()
  await expect(page.getByRole("list", { name: "Changed files" }).getByRole("listitem")).toHaveCount(
    4,
  )
  await expect(git).toHaveAttribute("aria-description", "4")
  await expect(page.getByRole("link", { name: "Open in Git" })).toBeVisible()
  // The bar says which half is up; the column's own strip would say it twice.
  // The bar's stop is a button too, so the one Files button shown is the bar's.
  await expect(
    page.getByRole("button", { name: "Files", exact: true }).filter({ visible: true }),
  ).toHaveCount(1)
  await expect(bar.getByRole("button", { name: "Files", exact: true })).toBeVisible()

  await bar.getByRole("button", { name: "Files" }).click()
  await expect(bar.getByRole("button", { name: "Files" })).toHaveAttribute("aria-current", "page")
  await page
    .getByRole("button", { name: /README\.md/ })
    .first()
    .click()
  const editor = page.locator(".monaco-editor")
  await expect(editor.last()).toBeVisible({ timeout: 15_000 })
  // The other half is leaving the file, from the bar as from the strip.
  await git.click()
  await expect(editor).toHaveCount(0)
  await expect(page.getByRole("group", { name: "Git view" })).toBeVisible()

  // Back at the shell the count stays on the bar.
  await bar.getByRole("button", { name: "Terminal" }).click()
  await expect(page.locator(".xterm-screen:visible")).toHaveCount(1)
  await expect(git).toHaveAttribute("aria-description", "4")
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

for (const width of [390, 1440]) {
  test.describe(`file removal in the terminal at ${width}px`, () => {
    const phone = width === 390
    test.use({ hasTouch: phone, isMobile: phone, viewport: { width, height: 844 } })

    test("a reversible move and permanent deletion both keep Cancel first", async ({ page }) => {
      const { mutations } = await mockWorkbench(page, "files")
      const path = "/home/ubuntu/Just-Dashboard/README.md"
      let available = true
      const inspected: (string | null)[] = []
      await page.route("**/api/v1/files/trash/check?*", (route) => {
        inspected.push(new URL(route.request().url()).searchParams.get("path"))
        return route.fulfill({
          json: available
            ? { path, available, keepDays: 30 }
            : { path, available, reason: "the mount has no trash folder" },
        })
      })
      await page.goto("/terminal")
      if (phone) {
        const bar = page.getByRole("navigation", { name: "Terminal" })
        await bar.getByRole("button", { name: "Files" }).tap()
      }
      const readme = page.getByRole("button", { name: /README\.md/ }).first()
      const remove = page.getByRole("button", { name: "Delete", exact: true })
      for (const trash of [true, false]) {
        available = trash
        await readme.focus()
        if (phone) await remove.tap()
        else await remove.press("Enter")
        const confirm = page.getByRole("alertdialog", {
          name: trash ? "Move README.md to Trash" : "Delete README.md permanently",
        })
        await expect(confirm.getByRole("button", { name: "Cancel", exact: true })).toBeFocused()
        await expect(confirm).toContainText(path)
        await expect(confirm).toContainText(trash ? "30 days" : "the mount has no trash folder")
        const action = confirm.getByRole("button", {
          name: trash ? "Move to Trash" : "Delete permanently",
          exact: true,
        })
        await page.keyboard.press("Tab")
        await expect(action).toBeFocused()
        await expect(action).toBeInViewport({ ratio: 1 })
        await page.keyboard.press("Escape")
        await expect(confirm).toHaveCount(0)
        await expect(remove).toBeFocused()
      }
      expect(inspected).toEqual([path, path])
      expect(mutations.filter((entry) => entry.path === "/files/delete")).toEqual([])
    })
  })
}
