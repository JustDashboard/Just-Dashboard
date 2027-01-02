import { expect, test, type Page } from "@playwright/test"
import { heldResponse } from "./progress-recording"
import { stillFrame } from "./risen"
import { DEPLOYMENTS, mockStackDetail, PREVIEW } from "./stack-detail-fixture"

/**
 * A stack's Compose tab (`/docker/stacks/<name>?tab=compose`), over `shop`:
 * the compose file, what deploying it would do and what earlier deploys ran,
 * in one column with the editor above two expandable sections.
 */

// Monaco takes a while to come up on a busy machine, and most of these open it.
test.describe.configure({ timeout: 90_000 })

const tab = (page: Page) => page.locator("[data-slot=stack-compose]")
const header = (page: Page, section = "file") =>
  tab(page).locator(`[data-compose-section="${section}"] [data-slot=panel-header]`).first()
const toggle = (page: Page, section: string) =>
  header(page, section).locator("button[aria-expanded]")
const closeSection = (page: Page) => tab(page).getByRole("button", { name: "Close", exact: true })

async function edit(page: Page, from: string, to: string) {
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await page.evaluate(
    ([a, b]) => {
      type Editor = { getValue(): string; setValue(v: string): void }
      const editor = (
        window as unknown as { monaco: { editor: { getEditors(): Editor[] } } }
      ).monaco.editor.getEditors()[0]
      editor.setValue(editor.getValue().replace(a, b))
    },
    [from, to],
  )
}

test("Compose opens on the file in the centred configuration column with preview and history collapsed", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=compose")
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20000 })
  await expect(tab(page).getByRole("radiogroup")).toHaveCount(0)
  await expect(toggle(page, "preview")).toHaveAttribute("aria-expanded", "false")
  await expect(toggle(page, "history")).toHaveAttribute("aria-expanded", "false")
  const column = (await tab(page).locator("[data-slot=settings-column]").boundingBox())!
  const box = (await tab(page).boundingBox())!
  expect(column.width).toBeLessThanOrEqual(768)
  expect(column.x + column.width / 2).toBeCloseTo(box.x + box.width / 2, 0)
  await toggle(page, "preview").click()
  await expect(page).toHaveURL(/tab=preview/)
  await expect(page.locator(".monaco-editor")).toHaveCount(1)
  await toggle(page, "history").click()
  await expect(page).toHaveURL(/tab=history/)
  await expect(page.getByRole("list", { name: "Deployments" })).toBeInViewport()
  await expect(page.getByRole("tab", { name: "Overview" })).toBeInViewport()
  await expect(toggle(page, "preview")).toHaveAttribute("aria-expanded", "false")
  await closeSection(page).click()
  await expect(page).toHaveURL(/tab=compose/)
})

test("File: the outline jumps to a service, and an edit survives a look at Preview and History", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=compose")

  const outline = page.getByRole("navigation", { name: "Outline" })
  await expect(outline.getByRole("button", { name: /^web/ })).toBeVisible({ timeout: 15_000 })
  for (const service of ["web", "api", "worker", "db", "cache", "search"]) {
    await expect(outline.getByRole("button", { name: new RegExp(`^${service}`) })).toBeVisible()
  }
  await expect(header(page).getByText("Saved", { exact: true })).toBeVisible()
  await expect(header(page).getByText("compose.yaml")).toBeVisible()
  await expect(header(page).getByRole("button", { name: "Save", exact: true })).toHaveCount(0)

  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await outline.getByRole("button", { name: /^db/ }).click()
  await expect(page.locator("[data-slot='pane-footer']").getByText("services · db")).toBeVisible()

  // The outline's rows are one height, services and sections alike.
  const heights = await outline
    .getByRole("button")
    .evaluateAll((all) => all.map((b) => b.getBoundingClientRect().height))
  expect(new Set(heights).size).toBe(1)

  await edit(page, "\n  db:\n", "\n  db:  # pinned\n")
  await expect(header(page).getByText("Unsaved changes")).toBeVisible()
  await expect(header(page).getByRole("button", { name: "Save", exact: true })).toBeVisible()
  // The page marks the draft on its own view strip.
  await expect(page.getByRole("tab", { name: /^Compose/ })).toContainText("Unsaved")
  await header(page)
    .getByRole("button", { name: /^Review/ })
    .click()
  await expect(
    page.getByRole("region", { name: "Changes" }).getByRole("region", { name: "db" }),
  ).toContainText("# pinned")

  await toggle(page, "preview").click()
  await expect(page.getByRole("heading", { name: /^Deploy will/ })).toBeVisible()
  await toggle(page, "history").click()
  await expect(page.getByRole("list", { name: "Deployments" })).toBeVisible()
  await closeSection(page).click()
  await expect(header(page).getByText("Unsaved changes")).toBeVisible()
  // Back where it was left: the draft, still under review.
  await expect(page.getByRole("region", { name: "Changes" })).toContainText("# pinned")
})

test("Overview protects the open draft on reload and before deploying the saved file", async ({
  page,
}) => {
  const mocks = await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=compose")
  await edit(page, "\n  db:\n", "\n  db:  # my draft\n")
  await page.getByRole("tab", { name: "Overview" }).click()
  await expect(page.getByRole("tab", { name: /^Compose/ })).toContainText("Unsaved")
  expect(
    await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }),
  ).toBe(true)

  await page
    .locator("[data-slot=host-identity]")
    .getByRole("button", { name: "Deploy", exact: true })
    .click()
  const dialog = page.getByRole("dialog", { name: "Deploy saved file" })
  await expect(dialog).toContainText("Your unsaved Compose changes stay in the editor.")
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await page.getByRole("tab", { name: /^Compose/ }).click()
  await header(page).getByRole("button", { name: "Review" }).click()
  await expect(page.getByRole("region", { name: "Changes" })).toContainText("# my draft")
  expect(mocks.runs).toEqual([])
})

test("File: Validate answers for the draft, in the file header and on a phone in a line", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=compose")

  await edit(page, "\n  db:\n", "\n  db:  # pinned\n")
  await expect(header(page).getByText("Unsaved changes")).toBeVisible()
  const sent = page.waitForRequest("**/api/v1/docker/stacks/shop/validate")
  await header(page).getByRole("button", { name: "Validate", exact: true }).click()
  // What is validated is the draft, and the answer is said over "Unsaved".
  expect((await sent).postDataJSON().content).toContain("# pinned")
  await expect(header(page).getByText("Valid · 6 services")).toBeVisible()
  await expect(header(page).getByText("Unsaved changes")).toHaveCount(0)
  // The draft is still marked unsaved where the page marks it.
  await expect(page.getByRole("tab", { name: /^Compose/ })).toContainText("Unsaved")
  // An edit takes the answer back: it was for the text before it.
  await edit(page, "# pinned", "# pinned too")
  await expect(header(page).getByText("Unsaved changes")).toBeVisible()

  // A phone's header has no room for the status; the answer is a line over the file.
  await page.setViewportSize({ width: 390, height: 844 })
  await header(page).getByRole("button", { name: "Validate", exact: true }).click()
  await expect(tab(page).getByRole("status")).toHaveText("Valid. Compose reads 6 services.")
  await expect(tab(page).getByRole("status")).toBeVisible()
})

test("Preview says it reads the file on disk while the File view holds an unsaved draft", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=compose")

  const note = page.getByText("The file on disk, not your unsaved draft")
  await toggle(page, "preview").click()
  await expect(page.getByRole("heading", { name: /^Deploy will/ })).toBeVisible()
  await expect(note).toHaveCount(0)

  await closeSection(page).click()
  await edit(page, "\n  db:\n", "\n  db:  # pinned\n")
  await toggle(page, "preview").click()
  await expect(note).toBeVisible()
  await expect(
    header(page, "preview").getByRole("button", { name: "Deploy saved file" }),
  ).toBeVisible()

  // On a phone the note is a line of its own, not a wrap after a separator,
  // and a moved image keeps its repository and new tag whole: the old tag
  // gives way, as the row's Why already says the image changed.
  await page.setViewportSize({ width: 390, height: 844 })
  const against = page.getByText("Against the last deploy, 2 days ago")
  await expect(note).toBeVisible()
  expect((await note.boundingBox())!.x).toBeCloseTo((await against.boundingBox())!.x, 0)
  const worker = page.locator("li[data-change]").filter({ hasText: "worker" })
  await expect(worker.getByText("3.11-slim")).toBeHidden()
  for (const part of ["python", "3.12-slim"]) {
    const cut = await worker
      .getByText(part, { exact: true })
      .evaluate((el) => el.scrollWidth > el.clientWidth)
    expect(cut, `${part} is cut`).toBe(false)
  }
})

test("File: a save says it is not deployed yet in one line, and Deploy takes the file header", async ({
  page,
}) => {
  const mocks = await mockStackDetail(page)
  const writes: Record<string, unknown>[] = []
  await page.route("**/api/v1/docker/stacks/shop/config", (route) => {
    if (route.request().method() === "GET") return route.fallback()
    writes.push(route.request().postDataJSON())
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ validation: { valid: true, services: ["web"] }, revision: "saved" }),
    })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=preview")
  await expect(page.getByRole("heading", { name: /^Deploy will/ })).toBeVisible()
  await closeSection(page).click()
  await edit(page, "QUEUE_CONCURRENCY: 4", "QUEUE_CONCURRENCY: 8")
  await header(page).getByRole("button", { name: "Save", exact: true }).click()
  await expect.poll(() => writes.length).toBe(1)
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toContainText(
    "Not deployed yet.",
  )
  // A plan from before this save cannot answer for the file we are about to deploy.
  const nextPlan = page.waitForRequest("**/api/v1/docker/stacks/shop/preview")
  await toggle(page, "preview").click()
  await nextPlan
  await expect(page.getByRole("heading", { name: /^Deploy will/ })).toBeVisible()
  await closeSection(page).click()
  await header(page).getByRole("button", { name: "Deploy", exact: true }).click()
  await expect.poll(() => mocks.runs).toEqual(["up"])
})

test("File: a file changed on disk keeps the draft until the current file is reviewed", async ({
  page,
}) => {
  await mockStackDetail(page)
  let revision = "opened"
  let content = "name: shop\nservices:\n  web:\n    image: nginx:old\n"
  const writes: Record<string, unknown>[] = []
  await page.route("**/api/v1/docker/stacks/shop/config", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ path: "/srv/shop/compose.yaml", content, revision }),
      })
    const body = route.request().postDataJSON()
    writes.push(body)
    if (body.expectedRevision !== revision)
      return route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "content_conflict", message: "Changed on disk" } }),
      })
    content = body.content
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ validation: { valid: true, services: ["web"] }, revision: "saved" }),
    })
  })
  await page.goto("/docker/stacks/shop?tab=compose")
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await page.locator(".monaco-editor").click()
  await page.keyboard.press("Control+End")
  await page.keyboard.insertText("# MY DRAFT")
  revision = "external"
  content = "name: shop\nservices:\n  web:\n    image: nginx:native\n"
  await header(page).getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByRole("alert").filter({ hasText: "Your draft is kept" })).toBeVisible()
  await expect(page.locator(".monaco-editor")).toContainText("MY DRAFT")
  expect(writes[0].expectedRevision).toBe("opened")
  await page.getByRole("button", { name: "Review current file", exact: true }).click()
  await expect(page.getByText("nginx:native", { exact: false })).toBeVisible()
  await header(page).getByRole("button", { name: "Save", exact: true }).click()
  await expect.poll(() => writes.length).toBe(2)
  expect(writes[1].expectedRevision).toBe("external")
})

test("Preview says what Deploy will do to each service in rows of one height, and deploys", async ({
  page,
}) => {
  const mocks = await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  // The old Deploy preview address lands on this view.
  await page.goto("/docker/stacks/shop?tab=preview")

  await expect(toggle(page, "preview")).toHaveAttribute("aria-expanded", "true")
  await expect(
    page.getByRole("heading", { name: "Deploy will recreate 2 services and create 1" }),
  ).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText("No volume removed")).toBeVisible()
  await expect(page.getByText("Against the last deploy, 2 days ago")).toBeVisible()
  // The bar that drew the same list again is gone.
  await expect(page.locator("[role=img][aria-label*='Recreate']")).toHaveCount(0)

  const rows = page.locator("tr[data-change]")
  expect(await rows.evaluateAll((r) => r.map((row) => row.getAttribute("data-change")))).toEqual([
    "recreate",
    "recreate",
    "create",
    "unchanged",
    "unchanged",
    "unchanged",
  ])
  const heights = await rows.evaluateAll((all) => all.map((r) => r.getBoundingClientRect().height))
  expect(new Set(heights).size).toBe(1)
  const worker = rows.filter({ hasText: "worker" })
  for (const part of ["python", "3.11-slim", "3.12-slim"]) {
    const label = worker.getByText(part, { exact: true })
    await expect(label).toBeVisible()
    expect(await label.evaluate((el) => el.scrollWidth > el.clientWidth), part).toBe(false)
  }
  await expect(worker.getByText("environment", { exact: true })).toBeVisible()

  const changes = page.getByRole("region", { name: "Compose file changes" })
  await expect(changes.getByRole("region", { name: "api" })).toContainText("mem_limit: 1g")
  await expect(changes.getByRole("region", { name: "worker" })).toContainText("QUEUE_CONCURRENCY")
  await expect(page.getByRole("region", { name: "Volumes" })).toContainText("shop_pgdata")

  await header(page, "preview").getByRole("button", { name: "Deploy", exact: true }).click()
  await expect.poll(() => mocks.runs).toEqual(["up"])
})

test("Preview heads each file that changed by its name where the stack runs more than one", async ({
  page,
}) => {
  await mockStackDetail(page, {
    preview: {
      ...PREVIEW,
      files: [
        {
          path: "/srv/shop/compose.prod.yaml",
          diff: [
            { kind: "same", text: "  api:", section: "api" },
            { kind: "removed", text: "    replicas: 2", section: "api" },
            { kind: "added", text: "    replicas: 3", section: "api" },
          ],
        },
      ],
    },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=preview")

  const changes = page.getByRole("region", { name: "Compose file changes" })
  await expect(changes.getByRole("heading", { name: "compose.yaml", exact: true })).toBeVisible({
    timeout: 15_000,
  })
  const prod = changes.getByRole("region", { name: "compose.prod.yaml" })
  await expect(prod.getByRole("heading", { name: "compose.prod.yaml" })).toBeVisible()
  await expect(prod).toContainText("replicas: 3")
  await expect(changes.getByRole("region", { name: "compose.yaml", exact: true })).toContainText(
    "mem_limit: 1g",
  )
  // The count over the panel is every file's: 4 + 1 added, 2 + 1 removed.
  await expect(changes.locator("[data-slot=panel-header]")).toContainText("+5")
  await expect(changes.locator("[data-slot=panel-header]")).toContainText("−3")
})

test("Preview offers no Deploy where deploying would change nothing", async ({ page }) => {
  await mockStackDetail(page, {
    preview: {
      project: "shop",
      action: "up",
      services: [
        { name: "web", change: "unchanged", reason: "As it runs.", fields: [], inferred: false },
      ],
      recreate: 0,
      start: 0,
      unchanged: 1,
      create: 0,
      remove: 0,
      volumesRemoved: [],
      volumesKept: [],
      diff: [],
      summary: "Nothing is expected to change.",
      caveats: [],
    },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=preview")
  await expect(page.getByRole("heading", { name: "Deploy would change nothing" })).toBeVisible({
    timeout: 15_000,
  })
  await expect(page.getByText("Against what runs now")).toBeVisible()
  await expect(
    header(page, "preview").getByRole("button", { name: "Deploy", exact: true }),
  ).toHaveCount(0)
})

test("History reads a deployment against the file now, and Restore opens it in File as a draft", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  // The old History address lands on this view.
  await page.goto("/docker/stacks/shop?tab=history")

  await expect(toggle(page, "history")).toHaveAttribute("aria-expanded", "true", { timeout: 15000 })
  const rail = page.getByRole("list", { name: "Deployments" })
  await expect(rail.getByRole("button")).toHaveCount(6)
  const heights = await rail
    .getByRole("button")
    .evaluateAll((all) => all.map((b) => b.getBoundingClientRect().height))
  expect(new Set(heights).size).toBe(1)
  await expect(page.getByRole("heading", { name: /^Restarted/ })).toBeVisible()
  // The newest record ran the worker on 3.11; the file on disk has moved on.
  await expect(page.getByRole("region", { name: "Since then" })).toContainText("python:3.12-slim")
  await expect(page.getByText("every image still here")).toBeVisible()

  // An older one lost an image; its file goes into the editor, unsaved.
  const width = (await rail.boundingBox())!.width
  await rail.getByRole("button", { name: /Recreated/ }).click()
  await expect(page.getByText("api is no longer on this server")).toBeVisible()
  expect((await rail.boundingBox())!.width).toBe(width)
  await page.getByRole("button", { name: "Restore", exact: true }).click()
  await expect(toggle(page, "history")).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByText(/^The file from the deployment/)).toBeVisible()
  await expect(header(page).getByText("Unsaved changes")).toBeVisible()
  // It opens on its differences from the file on disk.
  await expect(page.getByRole("region", { name: "Changes" })).toContainText("node:20-alpine")
})

test("Restore asks before it replaces an unsaved edit, and the restored file keeps the save's guard", async ({
  page,
}) => {
  await mockStackDetail(page)
  // The file on disk once something else changed it.
  const disk: { changed?: string } = {}
  await page.route("**/api/v1/docker/stacks/shop/config", async (route) => {
    if (route.request().method() !== "GET" || disk.changed === undefined) return route.fallback()
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        path: "/srv/shop/compose.yaml",
        content: disk.changed,
        revision: "r2",
      }),
    })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=compose")

  await edit(page, "\n  db:\n", "\n  db:  # pinned\n")
  const onDisk = await page.evaluate(() => {
    type Editor = { getValue(): string }
    const editor = (
      window as unknown as { monaco: { editor: { getEditors(): Editor[] } } }
    ).monaco.editor.getEditors()[0]
    return editor.getValue().replace("  # pinned", "")
  })
  await toggle(page, "history").click()
  const rail = page.getByRole("list", { name: "Deployments" })
  await rail.getByRole("button", { name: /Recreated/ }).click()
  await page.getByRole("button", { name: "Restore", exact: true }).click()

  // The edit is the reader's work: Restore asks, and keeping it changes nothing.
  const dialog = page.getByRole("dialog", { name: "Replace your draft" })
  await expect(dialog).toBeVisible()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog).toHaveCount(0)
  await expect(toggle(page, "history")).toHaveAttribute("aria-expanded", "true")
  await closeSection(page).click()
  await header(page)
    .getByRole("button", { name: /^Review/ })
    .click()
  await expect(page.getByRole("region", { name: "Changes" })).toContainText("# pinned")

  await toggle(page, "history").click()
  await rail.getByRole("button", { name: /Recreated/ }).click()
  await page.getByRole("button", { name: "Restore", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Replace your draft" })
    .getByRole("button", { name: "Replace" })
    .click()
  await expect(toggle(page, "history")).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByRole("region", { name: "Changes" })).toContainText("node:20-alpine")
  await expect(page.getByRole("region", { name: "Changes" })).not.toContainText("# pinned")

  // The file changes on disk while the reader is on the Overview: back in
  // Compose the restored draft is held against the file it was made over, as
  // an edit is, rather than quietly taking the new file's revision.
  await page.getByRole("tab", { name: "Overview" }).click()
  disk.changed = onDisk.replace("\n  db:\n", "\n  db:  # elsewhere\n")
  await page.getByRole("tab", { name: /^Compose/ }).click()
  await expect(page.getByText("Changed on disk.")).toBeVisible()
})

test("History can retry a failed file comparison before offering Restore", async ({ page }) => {
  await mockStackDetail(page)
  await page.route(
    "**/api/v1/docker/stacks/shop/config",
    (route) =>
      route.fulfill({
        status: 502,
        json: { error: { message: "The disk is offline.", retryable: true } },
      }),
    { times: 1 },
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=history")
  const comparison = page.getByRole("region", { name: "Since then" })
  const restore = tab(page).getByRole("button", { name: "Restore" })
  await expect(comparison.getByRole("alert")).toBeVisible()
  await expect(restore).toHaveCount(0)
  await comparison.getByRole("button", { name: "Try again" }).click()
  await expect(comparison).toContainText("python:3.12-slim")
  await expect(restore).toBeVisible()
})

test("Preview keeps a failed recheck visible without offering its old plan", async ({ page }) => {
  await mockStackDetail(page)
  await page.goto("/docker/stacks/shop?tab=preview")
  const deploy = header(page, "preview").getByRole("button", { name: "Deploy", exact: true })
  await expect(deploy).toBeVisible()
  await page.route(
    "**/api/v1/docker/stacks/shop/preview",
    (route) => route.fulfill({ status: 502, json: { error: { message: "Preview unavailable." } } }),
    { times: 1 },
  )
  await header(page, "preview").getByRole("button", { name: "Check again" }).click()
  await expect(tab(page).getByText("Not updating")).toBeVisible()
  await expect(deploy).toHaveCount(0)
  await tab(page).getByRole("button", { name: "Try again" }).click()
  await expect(deploy).toBeVisible()
})

test.describe("Touch phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("the file header holds its height, and replacing or discarding a draft clears its validation", async ({
    page,
  }) => {
    await mockStackDetail(page)
    const problem = "yaml: line 4: mapping values are not allowed in this context"
    await page.route("**/api/v1/docker/stacks/shop/validate", (route) =>
      route.fulfill({ json: { valid: false, error: problem, services: [] } }),
    )
    await page.goto("/docker/stacks/shop?tab=compose")
    const editor = page.locator(".monaco-editor")
    await expect(editor).toBeVisible({ timeout: 20_000 })
    const top = (await editor.boundingBox())!.y
    await edit(page, "\n  db:\n", "\n  db:  # changed\n")
    await expect(header(page).getByRole("button", { name: "Review" })).toBeVisible()
    expect((await editor.boundingBox())!.y).toBe(top)

    const bar = page.getByRole("navigation", { name: "Compose file" })
    const outline = bar.getByRole("button", { name: "Outline" })
    await outline.click()
    const row = page.getByRole("navigation", { name: "Outline" }).getByRole("button").first()
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await header(page).getByRole("button", { name: "Review" }).click()
    const changes = page.getByRole("region", { name: "Changes" })
    await expect(changes).toContainText("# changed")
    await expect(changes).toBeVisible()
    await outline.click()
    await header(page).getByRole("button", { name: "Validate" }).click()
    const error = tab(page).getByRole("alert")
    await expect(error).toBeVisible()
    await error.getByRole("button", { name: problem }).tap()
    const details = page.getByRole("dialog", { name: "Validation error" })
    await expect(details).toHaveText(problem)
    await error.getByRole("button", { name: problem }).tap()
    await expect(details).toBeHidden()

    await toggle(page, "history").click()
    await page.getByRole("button", { name: /Recreated/ }).click()
    await page.getByRole("button", { name: "Restore", exact: true }).click()
    await page
      .getByRole("dialog", { name: "Replace your draft" })
      .getByRole("button", { name: "Replace" })
      .click()
    await expect(changes).toContainText("node:20-alpine")
    await expect(error).toHaveCount(0)
    await expect(tab(page).getByText("Save anyway")).toHaveCount(0)

    await header(page).getByRole("button", { name: "More for the compose file" }).click()
    await expect(page.getByRole("menuitemcheckbox", { name: "Wrap long lines" })).toBeChecked()
    await page.getByRole("menuitem", { name: "Discard the draft" }).click()
    await page
      .getByRole("dialog", { name: "Discard your draft" })
      .getByRole("button", { name: "Discard" })
      .click()
    await expect(changes).toHaveCount(0)
    await expect(editor).toBeVisible()
    await expect(header(page).getByRole("button", { name: "Save", exact: true })).toHaveCount(0)
  })

  test("History takes Back when the record arrives and releases it when both panes fit", async ({
    page,
  }) => {
    await mockStackDetail(page)
    const pending = await heldResponse(
      page,
      "/docker/stacks/shop/deployments",
      DEPLOYMENTS,
      200,
      "GET",
    )
    const back = page.getByRole("button", { name: "Back to the deployments" })
    const rail = page.getByRole("list", { name: "Deployments" })
    try {
      await page.goto("/docker/stacks/shop?tab=history")
      const history = page.getByRole("navigation", { name: "History" })
      const record = history.getByRole("button", { name: "Record" })
      await expect.poll(pending.calls).toBeGreaterThan(0)
      await page.evaluate(() => window.history.pushState(window.history.state, "", "#deployments"))
      await record.tap()
      await expect(record).toHaveAttribute("aria-current", "page")
      await expect(back).toHaveCount(0)
    } finally {
      pending.release()
    }
    await expect(back).toBeVisible()
    await page.evaluate(() => window.history.back())
    const selected = rail.getByRole("button", { name: /Restarted/ })
    await expect(selected).toBeFocused()
    await expect(page).toHaveURL(/#deployments$/)

    await selected.tap()
    await expect(back).toBeFocused()
    await page.setViewportSize({ width: 844, height: 390 })
    await expect(rail).toBeVisible()
    await expect(back).toBeHidden()
    // Let the return control's resize observer see the new layout before Back.
    await stillFrame(page)
    await page.evaluate(() => window.history.back())
    await expect(page).toHaveURL(/\/docker\/stacks\/shop\?tab=history$/)
  })

  test("each view is one pane over a bar at the foot", async ({ page }) => {
    await mockStackDetail(page)
    await page.goto("/docker/stacks/shop?tab=compose")

    const bar = page.getByRole("navigation", { name: "Compose file" })
    await expect(bar).toBeVisible()
    await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole("navigation", { name: "Outline" })).toBeHidden()
    await bar.getByRole("button", { name: "Outline" }).click()
    await expect(bar.getByRole("button", { name: "Outline" })).toHaveAttribute(
      "aria-current",
      "page",
    )
    await page
      .getByRole("navigation", { name: "Outline" })
      .getByRole("button", { name: /^db/ })
      .click()
    await expect(bar.getByRole("button", { name: "File" })).toHaveAttribute("aria-current", "page")
    await expect(page.locator(".monaco-editor")).toBeVisible()

    await toggle(page, "history").click()
    const history = page.getByRole("navigation", { name: "History" })
    const rail = page.getByRole("list", { name: "Deployments" })
    await expect(rail).toBeVisible()
    await rail.getByRole("button", { name: /Recreated/ }).click()
    await expect(history.getByRole("button", { name: "Record" })).toHaveAttribute(
      "aria-current",
      "page",
    )
    await expect(rail).toBeHidden()
    const back = page.getByRole("button", { name: "Back to the deployments" })
    await expect(back).toBeFocused()
    await back.click()
    await expect(rail).toBeVisible()
    const selected = rail.getByRole("button", { name: /Recreated/ })
    await expect(selected).toBeFocused()
    await page.evaluate(() => window.history.pushState(window.history.state, "", "#deployments"))
    await selected.tap()
    await expect(back).toBeFocused()
    await page.evaluate(() => window.history.back())
    await expect(selected).toBeFocused()
    await expect(page).toHaveURL(/#deployments$/)

    await toggle(page, "preview").click()
    await expect(page.locator("li[data-change]").first()).toBeVisible()
    const preview = tab(page).locator("[data-slot=stack-preview]")
    expect(await preview.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
    await preview.getByRole("button", { name: "Why worker" }).tap()
    await expect(page.getByRole("dialog", { name: "Why worker" })).toContainText("python:3.12-slim")
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0)
  })
})
