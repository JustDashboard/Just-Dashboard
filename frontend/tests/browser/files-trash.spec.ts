import { expect, test, type Page, type Route } from "@playwright/test"
import { expectPressBoxes } from "./press-box"
import { stillFrame } from "./risen"
import { expectTextFits } from "./text-fit"
import { leaveAndChange, nextRound, open, slowly } from "./instant-fixture"

/**
 * The Trash, undo and the index-backed Find, against a mocked API.
 *
 *   a delete moves to the Trash and says so before and after, with Undo on
 *   the notice and on Ctrl+Z, which restores it;
 *
 *   Shift+Delete, and anything the Trash cannot take, is a permanent delete
 *   that says why and offers no Undo;
 *
 *   a rename, a move and a copy are undone by Ctrl+Z, the newest first;
 *
 *   the Trash is a place in the sidebar and a page of its own, listing where
 *   each thing came from, when, by whom and how long it is kept, with
 *   Restore (asking when the place is taken), Delete permanently and Empty
 *   Trash, its rows one height at 1280 and at 390;
 *
 *   Find says how old the index is that answered it.
 */

const now = Date.now()
const home = "/home/operator"
const iso = (ms: number) => new Date(ms).toISOString()
const DAY = 24 * 60 * 60 * 1000

const user = {
  authenticated: true,
  needsTotp: false,
  needsEnrollment: false,
  require2fa: false,
  capabilities: [
    "read",
    "service.control",
    "file.write",
    "terminal",
    "destructive",
    "system.admin",
  ],
  user: {
    id: 1,
    username: "operator",
    role: "admin",
    totpEnabled: true,
    disabled: false,
    mustChangePassword: false,
    lastLoginAt: iso(now),
    createdAt: iso(now),
  },
}

function entry(name: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    path: `${home}/${name}`,
    size: 12,
    mode: "-rw-r--r--",
    modeOctal: "0644",
    isDir: false,
    isSymlink: false,
    modified: iso(now),
    owner: "operator",
    group: "operator",
    uid: 1000,
    gid: 1000,
    ...overrides,
  }
}

function trashItem(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id: id.padEnd(32, "0"),
    name,
    originalPath: `${home}/site/${name}`,
    deletedAt: iso(now - 2 * 60 * 60 * 1000),
    deletedBy: "operator",
    expiresAt: iso(now + 29.5 * DAY),
    isDir: false,
    isSymlink: false,
    size: 2048,
    sizeKnown: true,
    owner: "operator",
    group: "operator",
    mode: "-rw-r--r--",
    modeOctal: "0644",
    folder: "/var/lib/just-dashboard/.jd-trash",
    ...overrides,
  }
}

type Call = { method: string; path: string; query: URLSearchParams; body: unknown }

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
}

/** A mocked server for Files and its Trash; `calls` is every write it was sent. */
async function mockServer(
  page: Page,
  options: {
    trash?: ReturnType<typeof trashItem>[]
    unavailable?: string
    restoreConflict?: boolean
    partialEmpty?: "denied" | "short"
    findIndex?: { ageSeconds: number; complete: boolean }
  } = {},
) {
  const calls: Call[] = []
  const trash = [...(options.trash ?? [])]
  let conflicted = false
  await page.routeWebSocket("**/api/v1/system/stream**", (socket) => socket.close())
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const method = request.method()
    if (method !== "GET") {
      calls.push({ method, path, query: url.searchParams, body: request.postDataJSON?.() ?? null })
    }
    if (path === "/auth/session") return json(route, user)
    if (path === "/updates/self") return json(route, { current: "0.9.1", latest: "0.9.1" })
    if (path === "/files/places")
      return json(route, {
        home,
        roots: ["/"],
        places: [
          { name: "operator", path: home, kind: "home", hint: "" },
          { name: "/", path: "/", kind: "root", hint: "" },
          { name: "Configuration", path: "/etc", kind: "notable", hint: "" },
        ],
        bookmarks: [],
        colours: {},
      })
    if (path === "/files/list")
      return json(route, {
        path: url.searchParams.get("path") ?? home,
        parent: "/home",
        roots: ["/"],
        entries: [
          entry("site", { isDir: true, mode: "drwxr-xr-x", modeOctal: "0755" }),
          entry("notes.md"),
          entry("report.csv"),
        ],
      })
    if (path === "/files/preview") {
      const target = url.searchParams.get("path") ?? ""
      return json(route, {
        path: target,
        name: target.split("/").pop() ?? "",
        kind: "text",
        text: "",
        size: 12,
      })
    }
    if (path === "/files/trash/check")
      return json(route, {
        path: url.searchParams.get("path"),
        available: !options.unavailable,
        reason: options.unavailable,
        keepDays: 30,
      })
    if (path === "/files/delete") {
      const target = url.searchParams.get("path") ?? ""
      const name = target.split("/").pop() ?? ""
      if (url.searchParams.get("permanent") === "true")
        return json(route, { trashed: false, path: target })
      const item = trashItem(`d${trash.length}`, name, {
        originalPath: target,
        deletedAt: iso(Date.now()),
      })
      trash.unshift(item)
      return json(route, { trashed: true, path: target, item })
    }
    if (path === "/files/trash/restore") {
      const { id, conflict } = request.postDataJSON()
      if (options.restoreConflict && !conflict && !conflicted) {
        conflicted = true
        return json(route, { error: { code: "already_exists", message: "already exists" } }, 409)
      }
      const item = trash.find((t) => t.id === id)
      const index = trash.indexOf(item!)
      if (index >= 0) trash.splice(index, 1)
      const name = conflict === "keep" ? `${item?.name} (2)` : item?.name
      return json(route, { path: `${home}/site/${name}`, name })
    }
    if (path === "/files/trash" && method === "GET")
      return json(route, {
        items: trash,
        bytes: trash.reduce((sum, t) => sum + t.size, 0),
        partial: false,
        keepDays: 30,
      })
    if (path === "/files/trash" && method === "DELETE") {
      if (options.partialEmpty && trash.length > 1) {
        trash.shift()
        if (options.partialEmpty === "short") return json(route, { removed: 1, bytes: 2048 })
        return json(route, { error: { code: "denied", message: "Read-only filesystem" } }, 403)
      }
      const removed = trash.length
      trash.length = 0
      return json(route, { removed, bytes: 0 })
    }
    if (path === "/files/trash/item") {
      const id = url.searchParams.get("id")
      const index = trash.findIndex((t) => t.id === id)
      if (index >= 0) trash.splice(index, 1)
      return route.fulfill({ status: 204 })
    }
    // Each move or copy names what landed, as the server does, for its undo.
    if (path === "/files/move" || path === "/files/copy")
      return json(route, { identity: `entry-${calls.length}` })
    if (path === "/files/find")
      return json(route, {
        root: url.searchParams.get("path"),
        hits: [
          {
            path: "/srv/app/notes-archive.md",
            name: "notes-archive.md",
            rel: "srv/app/notes-archive.md",
            dir: "srv/app",
            isDir: false,
            size: 10,
            score: 90,
            matches: [0, 1, 2, 3, 4],
          },
        ],
        truncated: false,
        total: 1,
        visited: 600000,
        elapsedMs: 120,
        source: options.findIndex ? "index" : "walk",
        index: options.findIndex
          ? {
              builtAt: iso(now - options.findIndex.ageSeconds * 1000),
              ageSeconds: options.findIndex.ageSeconds,
              entries: 600000,
              complete: options.findIndex.complete,
              building: false,
            }
          : undefined,
      })
    return json(route, [])
  })
  return { calls, trash }
}

const row = (page: Page, name: string) => page.locator(`tr[data-entry-path='${home}/${name}']`)
const trashList = (page: Page) => page.getByRole("list", { name: "Trash", exact: true })
const trashRows = (page: Page, width: number) =>
  width < 1024 ? trashList(page).getByRole("listitem") : page.locator("tr[data-trash-item]")
const details = (page: Page) => page.getByRole("dialog", { name: "Trash details" })
const trashMenu = (page: Page) => page.getByRole("button", { name: "Trash actions" })

async function openFiles(page: Page) {
  await page.goto("/files")
  await row(page, "notes.md").waitFor()
}

test("a delete goes to the Trash, says so, and Undo brings it back", async ({ page }) => {
  const { calls } = await mockServer(page)
  await openFiles(page)
  await row(page, "notes.md").click()
  await page.keyboard.press("Delete")
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("heading", { name: "Move to Trash" })).toBeVisible()
  await expect(dialog).toContainText("goes to the Trash")
  await expect(dialog).toContainText("kept 30 days")
  await expect(dialog).not.toContainText("permanently")
  await dialog.getByRole("button", { name: "Move to Trash" }).click()
  await expect(page.getByText("Moved notes.md to the Trash")).toBeVisible()
  const deleted = calls.find((c) => c.path === "/files/delete")!
  expect(deleted.query.get("path")).toBe(`${home}/notes.md`)
  expect(deleted.query.get("permanent")).toBeNull()

  await page.getByRole("button", { name: "Undo" }).click()
  await expect.poll(() => calls.filter((c) => c.path === "/files/trash/restore").length).toBe(1)
  expect(calls.find((c) => c.path === "/files/trash/restore")!.body).toEqual({
    id: "d0".padEnd(32, "0"),
  })
  await expect(page.getByText("Undid deleting notes.md")).toBeVisible()
})

test("Ctrl+Z undoes the last file operation, then the one before", async ({ page }) => {
  const { calls } = await mockServer(page)
  await openFiles(page)
  await row(page, "notes.md").click()
  await page.keyboard.press("F2")
  const input = page.getByRole("dialog").getByRole("textbox")
  await input.fill("ideas.md")
  // A text field keeps its own undo: Ctrl+Z in it touches no file.
  await input.press("Control+z")
  await input.fill("ideas.md")
  await input.press("Enter")
  await expect(page.getByText("Renamed to ideas.md")).toBeVisible()
  expect(calls.filter((c) => c.path === "/files/move")).toHaveLength(1)

  await row(page, "report.csv").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click()
  await expect(page.getByText(/Duplicated as/)).toBeVisible()

  await page
    .locator("[data-files-workspace] table")
    .first()
    .click({ position: { x: 5, y: 5 } })
  // The first undo's request is held until the second press is in, so the
  // second press lands while the first is still talking to the server, as it
  // does on a slow connection or runner: it was dropped then.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/files/delete**", async (route) => {
    await held
    await route.fallback()
  })
  const deleting = page.waitForRequest((request) => request.url().includes("/api/v1/files/delete"))
  await page.keyboard.press("Control+z")
  await deleting
  await page.keyboard.press("Control+z")
  release()
  await expect.poll(() => calls.filter((c) => c.path === "/files/delete").length).toBe(1)
  const trashed = calls.find((c) => c.path === "/files/delete")!
  expect(trashed.query.get("path")).toMatch(/report/)
  // Each undo names the entry its operation left, so a queued one cannot
  // reach something that took the name while it waited.
  const copied = calls.findIndex((c) => c.path === "/files/copy")
  expect(trashed.query.get("expect")).toBe(`entry-${copied + 1}`)
  await expect.poll(() => calls.filter((c) => c.path === "/files/move").length).toBe(2)
  const renamed = calls.findIndex((c) => c.path === "/files/move")
  expect(calls.filter((c) => c.path === "/files/move")[1].body).toEqual({
    from: `${home}/ideas.md`,
    to: `${home}/notes.md`,
    expect: `entry-${renamed + 1}`,
  })
  // One after the other, in the order asked for: the rename is undone only
  // once the duplicate is gone.
  const order = calls.map((c) => c.path).filter((p) => p === "/files/delete" || p === "/files/move")
  expect(order).toEqual(["/files/move", "/files/delete", "/files/move"])
})

test("a rename is still undone after the renamed file was saved in the editor", async ({
  page,
}) => {
  const { calls } = await mockServer(page)
  // The listing follows the rename, and the editor reads and saves the file.
  let names = ["notes.md", "report.csv"]
  await page.route("**/api/v1/files/list**", (route) =>
    json(route, {
      path: home,
      parent: "/home",
      roots: ["/"],
      entries: names.map((name) => entry(name)),
    }),
  )
  await page.route("**/api/v1/files/read**", (route) =>
    json(route, {
      path: new URL(route.request().url()).searchParams.get("path"),
      content: "# Ideas\n",
      size: 8,
      language: "markdown",
      binary: false,
      modeOctal: "0644",
      revision: "r1",
    }),
  )
  const saves: unknown[] = []
  await page.route("**/api/v1/files/write", async (route) => {
    saves.push(route.request().postDataJSON())
    // A save writes a new file over the name: the server says which file it
    // replaced (the one the rename left) and which it left.
    const renamed = calls.findIndex((c) => c.path === "/files/move")
    await json(route, {
      ...entry("ideas.md"),
      revision: "r2",
      identity: "entry-saved",
      previousIdentity: `entry-${renamed + 1}`,
    })
  })
  await openFiles(page)
  await row(page, "notes.md").click()
  await page.keyboard.press("F2")
  const input = page.getByRole("dialog").getByRole("textbox")
  await input.fill("ideas.md")
  names = ["ideas.md", "report.csv"]
  await input.press("Enter")
  await expect(page.getByText("Renamed to ideas.md")).toBeVisible()

  await row(page, "ideas.md").dblclick()
  const editor = page.getByRole("dialog")
  await expect(editor.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await editor.locator(".monaco-editor").click()
  await page.keyboard.press("Control+End")
  await page.keyboard.insertText("more\n")
  await editor.getByRole("button", { name: "Save", exact: true }).click()
  await expect.poll(() => saves.length).toBe(1)
  // Until the reply is drawn the file is still unsaved, and Escape asks before closing it.
  await expect(editor.getByText("Saved to disk")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(editor).toHaveCount(0)

  await page
    .locator("[data-files-workspace] table")
    .first()
    .click({ position: { x: 5, y: 5 } })
  await page.keyboard.press("Control+z")
  await expect.poll(() => calls.filter((c) => c.path === "/files/move").length).toBe(2)
  // The undo names the file the save left, which is the renamed file.
  expect(calls.filter((c) => c.path === "/files/move")[1].body).toEqual({
    from: `${home}/ideas.md`,
    to: `${home}/notes.md`,
    expect: "entry-saved",
  })
  await expect(page.getByText("Undid renaming notes.md")).toBeVisible()
})

test("an undo leaves alone what took the copy's name while it waited", async ({ page }) => {
  const { calls } = await mockServer(page)
  await openFiles(page)
  await row(page, "report.csv").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click()
  await expect(page.getByText(/Duplicated as/)).toBeVisible()
  // Something else has the copy's name now: the server says so.
  await page.route("**/api/v1/files/delete**", (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "entry_changed", message: "changed" } }),
    }),
  )
  await page
    .locator("[data-files-workspace] table")
    .first()
    .click({ position: { x: 5, y: 5 } })
  await page.keyboard.press("Control+z")
  await expect(page.getByText("Could not undo duplicating report.csv")).toBeVisible()
  await expect(page.getByText("Something else has taken its name since")).toBeVisible()
  expect(calls.filter((c) => c.path === "/files/trash/restore")).toHaveLength(0)
})

test("Shift+Delete deletes for good, and says it cannot be undone", async ({ page }) => {
  const { calls } = await mockServer(page)
  await openFiles(page)
  await row(page, "notes.md").click()
  await page.keyboard.press("Shift+Delete")
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("heading", { name: "Delete permanently" })).toBeVisible()
  await expect(dialog).toContainText("cannot be undone")
  await dialog.getByRole("button", { name: "Delete permanently" }).click()
  await expect(page.getByText("Deleted notes.md permanently")).toBeVisible()
  expect(calls.find((c) => c.path === "/files/delete")!.query.get("permanent")).toBe("true")
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0)

  // And the right-click menu offers the same.
  await row(page, "report.csv").click({ button: "right" })
  await expect(page.getByRole("menuitem", { name: /Delete permanently/ })).toBeVisible()
})

test("what the Trash cannot take is offered as a permanent delete, with the reason", async ({
  page,
}) => {
  const { calls } = await mockServer(page, { unavailable: "its filesystem is read-only" })
  await openFiles(page)
  await row(page, "notes.md").click()
  await page.keyboard.press("Delete")
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("heading", { name: "Delete permanently" })).toBeVisible()
  await expect(dialog).toContainText("cannot go to the Trash: its filesystem is read-only")
  await dialog.getByRole("button", { name: "Delete permanently" }).click()
  await expect(page.getByText("Deleted notes.md permanently")).toBeVisible()
  expect(calls.find((c) => c.path === "/files/delete")!.query.get("permanent")).toBe("true")
})

test("the Trash is a place, and lists what was deleted with the way back", async ({ page }) => {
  const { calls } = await mockServer(page, {
    trash: [
      trashItem("a1", "nginx.conf"),
      trashItem("b2", "old-release", {
        isDir: true,
        mode: "drwxr-xr-x",
        modeOctal: "0755",
        replaced: true,
        size: 5 * 1024 * 1024,
      }),
    ],
    restoreConflict: true,
  })
  await openFiles(page)
  const places = page.getByRole("navigation", { name: "Places" })
  await places.getByRole("link", { name: "Trash" }).click()
  await expect(page).toHaveURL(/\/files\/trash$/)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Trash")
  await expect(page.getByTestId("trash-summary")).toHaveText("2 items, 5.0 MB, each kept 30 days")
  const trashRow = (id: string) => page.locator(`tr[data-trash-item='${id.padEnd(32, "0")}']`)
  await expect(trashRow("a1")).toContainText("nginx.conf")
  await expect(trashRow("a1")).toContainText(`${home}/site`)
  await expect(trashRow("a1")).toContainText("2 hours ago by operator")
  await expect(trashRow("a1")).toContainText("29 days")
  await expect(places.getByRole("link", { name: "Trash" })).toHaveAttribute("aria-current", "page")

  // The details say it in sentences, and the address carries the choice.
  await trashRow("a1").getByRole("button", { name: "nginx.conf", exact: true }).click()
  await expect(page).toHaveURL(/item=a1/)
  await expect(page.getByText("Deleted 2 hours ago by operator, kept 29 more days")).toBeVisible()

  // Restoring onto a taken name asks, and Keep both restores beside it.
  await trashRow("a1").hover()
  await trashRow("a1").getByRole("button", { name: "Restore nginx.conf" }).click()
  const conflict = page.getByRole("dialog")
  await expect(conflict).toContainText("puts what is there in the Trash")
  await conflict.getByRole("button", { name: "Keep both" }).click()
  await expect(page.getByText("Restored nginx.conf (2)")).toBeVisible()
  const restores = calls.filter((c) => c.path === "/files/trash/restore")
  expect(restores.map((c) => c.body)).toEqual([
    { id: "a1".padEnd(32, "0") },
    { id: "a1".padEnd(32, "0"), conflict: "keep" },
  ])
  await expect(trashRow("a1")).toHaveCount(0)

  // Empty Trash is final, and says how much goes.
  await page.getByRole("button", { name: "Empty Trash" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("1 item, 5.0 MB")
  await expect(dialog).toContainText("cannot be undone")
  await dialog.getByRole("button", { name: "Empty Trash" }).click()
  await expect(page.getByText("The Trash is empty")).toBeVisible()
  expect(calls.some((c) => c.path === "/files/trash" && c.method === "DELETE")).toBe(true)
})

for (const grows of [false, true])
  test(`Empty Trash counts the listing confirmed after it ${grows ? "grows" : "shrinks"}`, async ({
    page,
  }) => {
    const first = trashItem("a1", "one.txt")
    const more = [trashItem("b2", "two.txt"), trashItem("c3", "three.txt")]
    const { trash } = await mockServer(page, {
      trash: grows ? [first] : [first, ...more],
      partialEmpty: grows ? "short" : undefined,
    })
    await page.goto("/files/trash")
    await page.getByRole("button", { name: "Empty Trash" }).click()
    const question = page.getByRole("dialog", { name: "Empty Trash" })
    await expect(question).toContainText(grows ? "1 item," : "3 items,")
    await expect(question.getByRole("button", { name: "Empty Trash" })).toBeEnabled()
    if (grows) trash.push(...more)
    else trash.splice(1)
    await nextRound(page)
    await expect(question).toContainText(grows ? "3 items," : "1 item,")
    await expect(question.getByRole("button", { name: "Empty Trash" })).toBeDisabled()
    if (grows) await expect(question).toContainText(more[0].originalPath)
    await question.getByRole("button", { name: "I have read it" }).click()
    await question.getByRole("button", { name: "Empty Trash" }).click()
    await expect(question).toBeHidden()
    const warning = page.getByText("Fewer items were removed than were listed. Check what remains.")
    const success = page.getByText("Emptied the Trash")
    await expect(grows ? warning : success).toBeVisible()
    await expect(grows ? success : warning).toHaveCount(0)
    expect(trash).toHaveLength(grows ? 2 : 0)
  })

test("Empty Trash waits for the server and asks again for a same-name replacement", async ({
  page,
}) => {
  const first = trashItem("a1", "one.txt")
  const replacement = trashItem("b2", "one.txt")
  const { calls, trash } = await mockServer(page, { trash: [first] })
  await page.goto("/files/trash")
  await expect(page.getByTestId("trash-summary")).toContainText("1 item")
  const release = await leaveAndChange(page, "/files/trash", (listing) => {
    listing.items = [replacement]
  })
  trash.splice(0, 1, replacement)
  await open(page, "/files/trash")
  await slowly(page.getByRole("button", { name: "Empty Trash" })).toBeVisible()
  await page.getByRole("button", { name: "Empty Trash" }).click()
  const question = page.getByRole("dialog", { name: "Empty Trash" })
  const empty = question.getByRole("button", { name: "Empty Trash" })
  await expect(empty).toBeDisabled()
  await expect(question).toContainText("Checking the items")
  release()
  await slowly(question).toContainText(replacement.originalPath)
  await expect(empty).toBeDisabled()
  expect(calls.filter((call) => call.method === "DELETE")).toEqual([])
  await question.getByRole("button", { name: "I have read it" }).click()
  await empty.click()
  await expect(question).toBeHidden()
  expect(calls.filter((call) => call.method === "DELETE").map((call) => call.body)).toEqual([
    { expectedIds: [replacement.id] },
  ])
})

test("Empty Trash checks for additions once more at confirmation", async ({ page }) => {
  const { trash, calls } = await mockServer(page, { trash: [trashItem("a1", "one.txt")] })
  await page.goto("/files/trash")
  await page.getByRole("button", { name: "Empty Trash" }).click()
  const question = page.getByRole("dialog", { name: "Empty Trash" })
  const empty = question.getByRole("button", { name: "Empty Trash" })
  await expect(empty).toBeEnabled()
  trash.push(trashItem("b2", "two.txt"))
  await empty.click()
  await expect(question).toBeHidden()
  await expect(page.getByTestId("trash-summary")).toContainText("2 items")
  await expect(page.getByText("Could not empty the Trash", { exact: true })).toBeVisible()
  expect(calls.filter((call) => call.method === "DELETE")).toEqual([])
})

test("Empty Trash stays closed to a press when nothing remains", async ({ page }) => {
  const { trash, calls } = await mockServer(page, { trash: [trashItem("a1", "one.txt")] })
  await page.goto("/files/trash")
  await page.getByRole("button", { name: "Empty Trash" }).click()
  const question = page.getByRole("dialog", { name: "Empty Trash" })
  await expect(question).toContainText("1 item,")
  await expect(question.getByRole("button", { name: "Empty Trash" })).toBeEnabled()
  trash.length = 0
  await nextRound(page)
  await expect(question).toContainText("The Trash is empty.")
  await expect(question.getByRole("button", { name: "Empty Trash" })).toBeDisabled()
  expect(calls.filter((call) => call.method === "DELETE")).toEqual([])
})

test("Trash keeps the last folder visible and yields both rails as text grows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const folder = "/srv/projects/weekly-snapshots/tenant-assets/deployments/archive/west"
  const path = folder + "/report.csv"
  await mockServer(page, { trash: [trashItem("a1", "report.csv", { originalPath: path })] })
  await page.goto("/files/trash")
  const from = page.getByTitle(folder, { exact: true })
  await expect(from).toBeVisible()
  expect(
    await from.evaluate((node) => {
      const text = node.querySelector("bdi")!.firstChild!
      const tail = document.createRange()
      tail.setStart(text, text.textContent!.length - 4)
      tail.setEnd(text, text.textContent!.length)
      const end = tail.getBoundingClientRect()
      const cell = node.getBoundingClientRect()
      return (
        node.scrollWidth > node.clientWidth && end.left >= cell.left && end.right <= cell.right + 1
      )
    }),
  ).toBe(true)
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "32px"
  })
  const choice = trashList(page).getByRole("button", { name: "report.csv", exact: true })
  await expect(choice).toBeInViewport({ ratio: 1 })
  await choice.click()
  await expect(details(page).getByText(path, { exact: true })).toBeVisible()
  await details(page).getByRole("button", { name: "Done", exact: true }).click()
  await expect(choice).toBeFocused()
})

for (const width of [1440, 390]) {
  test(`canceling a restore conflict returns to its file at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const { calls } = await mockServer(page, {
      trash: [trashItem("b2", "report.csv")],
      restoreConflict: true,
    })
    await page.goto("/files/trash")
    const restore = page.getByRole("button", { name: "Restore report.csv", exact: true })
    await restore.click()
    if (width < 1024) {
      await page
        .getByRole("dialog", { name: "Restore to original location?" })
        .getByRole("button", { name: "Restore", exact: true })
        .click()
    }
    const conflict = page.getByRole("dialog", { name: /already exists/ })
    await conflict.getByRole("button", { name: "Cancel" }).click()
    await expect(restore).toBeEnabled()
    await expect(restore).toBeFocused()
    expect(calls.filter((c) => c.path === "/files/trash/restore")).toHaveLength(1)
  })
}

for (const width of [1280, 1100, 390]) {
  test(`a trashed row is one height with or without its extras at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 })
    await mockServer(page, {
      trash: [
        trashItem("a1", "a.txt"),
        trashItem(
          "b2",
          "a-very-long-name-that-has-to-truncate-rather-than-wrap-onto-two-lines.tar.gz",
          {
            replaced: true,
            expiresAt: undefined,
            sizeKnown: false,
            deletedBy: undefined,
          },
        ),
      ],
    })
    await page.goto("/files/trash")
    const rows = trashRows(page, width)
    await expect(rows).toHaveCount(2)
    const heights = await rows.evaluateAll((all) =>
      all.map((r) => r.getBoundingClientRect().height),
    )
    // A name and an attribution on a phone, one line at a desk.
    expect(heights).toEqual(width < 1024 ? [58, 58] : [44, 44])
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    if (width >= 1024) {
      const table = page.getByRole("table", { name: "Trash" })
      expect(await table.locator("..").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      if (width < 1280) {
        await rows.first().getByRole("button", { name: "a.txt", exact: true }).press("Enter")
        await expect(details(page).getByText("a.txt", { exact: true })).toBeVisible()
        await page.keyboard.press("Escape")
        await expect(details(page)).toBeHidden()
      }
    } else {
      // One pane on a phone: the list, with the places and details on the bar.
      const bar = page.getByRole("navigation", { name: "Trash" })
      await bar.getByRole("button", { name: "Places" }).click()
      const trashPlace = page
        .getByRole("navigation", { name: "Places" })
        .getByRole("link", { name: "Trash" })
      await expect(trashPlace).toBeVisible()
      const place = await page
        .getByRole("navigation", { name: "Places" })
        .locator("li")
        .first()
        .boundingBox()
      expect(Math.round((await trashPlace.boundingBox())!.height)).toBe(Math.round(place!.height))
      await bar.getByRole("button", { name: "Trash" }).click()
      await rows.first().getByRole("button", { name: "a.txt", exact: true }).click()
      await expect(page.getByText(/Deleted 2 hours ago/)).toBeVisible()
    }
  })
}

test.describe("Trash on a phone", () => {
  test.use({ viewport: { width: 360, height: 760 }, hasTouch: true })

  test("enlarged text keeps both the name and the Trash actions in reach", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 770 })
    await mockServer(page, { trash: [trashItem("ff", "notes.md")] })
    await page.goto("/files/trash")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const list = trashList(page)
    for (const name of ["notes.md", "Restore notes.md", "Details for notes.md"]) {
      await expect(list.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 })
    }
    // The top edge of the name used to be closer to Restore than to the title.
    const file = list.getByRole("button", { name: "notes.md", exact: true })
    await expectPressBoxes(file)
    await file.tap({ position: { x: 120, y: 1 } })
    await expect(page).toHaveURL(/item=ff/)
  })

  test("a long Trash name wraps below the actions when text is doubled", async ({ page }) => {
    const name = "end-of-month-financial-report.pdf"
    await mockServer(page, { trash: [trashItem("ff", name)] })
    await page.goto("/files/trash")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const list = trashList(page)
    await expectTextFits(list.getByText(name, { exact: true }))
    await list.getByRole("button", { name, exact: true }).tap()
    await expect(details(page).getByText(name, { exact: true })).toBeVisible()
  })

  for (const width of [360, 390, 430]) {
    test(`at ${width}px each file has a visible Restore and Details returns to that file`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 760 })
      const name = "report-".repeat(16) + "final.pdf"
      const path = `${home}/${"a".repeat(130)}/${name}`
      const file = trashItem("ff", name, { originalPath: path })
      const many = Array.from({ length: 24 }, (_, i) => trashItem(`d${i}b`, `image-${i}.png`))
      const { calls } = await mockServer(page, { trash: [...many, file] })
      await page.goto("/files/trash")
      const list = trashList(page)
      const summary = page.getByTestId("trash-summary")
      await expect(summary).toHaveText("25 items, 50.0 KB, each kept 30 days")
      expect(await summary.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await expect(page.getByRole("table", { name: "Trash" })).toHaveCount(0)
      await expect(list.getByRole("button", { name: /^Restore / })).toHaveCount(25)
      await expect(list.getByRole("button", { name: /Delete|Empty/ })).toHaveCount(0)
      const restore = list.getByRole("button", { name: `Restore ${name}`, exact: true })
      await restore.scrollIntoViewIfNeeded()
      await expect(restore).toBeInViewport({ ratio: 1 })
      const box = (await restore.boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(44)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
      expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      const before = await list.evaluate((el) => el.scrollTop)
      expect(before).toBeGreaterThan(0)
      await list.getByRole("button", { name, exact: true }).tap()
      await expect(page).toHaveURL(/item=ff/)
      const sheet = details(page)
      await expect(sheet.getByText(name, { exact: true })).toBeVisible()
      await expect(sheet.getByText(path, { exact: true })).toBeVisible()
      await expect(sheet).toContainText("Deleted 2 hours ago by operator")
      for (const label of ["Restore", "Delete permanently", "Done"]) {
        await expect(sheet.getByRole("button", { name: label, exact: true })).toBeInViewport({
          ratio: 1,
        })
      }
      await sheet.getByRole("button", { name: "Done" }).tap()
      await expect(sheet).toBeHidden()
      await expect(page).not.toHaveURL(/item=/)
      await expect(restore).toBeInViewport({ ratio: 1 })
      expect(await list.evaluate((el) => el.scrollTop)).toBe(before)

      // A row shows the full destination before the first write, even for a very long path.
      await restore.tap()
      const question = page.getByRole("dialog", { name: "Restore to original location?" })
      await expect(question.getByText(path, { exact: true })).toBeVisible()
      await expect(question.getByRole("button", { name: "Restore", exact: true })).toBeInViewport({
        ratio: 1,
      })
      await question.getByRole("button", { name: "Cancel" }).tap()
      await expect(question).toBeHidden()
      expect(calls.filter((c) => c.path.startsWith("/files/trash"))).toEqual([])
    })
  }

  test("Restore names its destination and a conflict before Keep both writes", async ({ page }) => {
    const file = trashItem("b2", "report.csv")
    const { calls } = await mockServer(page, { trash: [file], restoreConflict: true })
    await page.goto("/files/trash")
    await trashList(page).getByRole("button", { name: "Restore report.csv" }).tap()
    const question = page.getByRole("dialog", { name: "Restore to original location?" })
    await expect(question).toContainText(file.originalPath)
    const restores = () => calls.filter((c) => c.path === "/files/trash/restore").map((c) => c.body)
    expect(restores()).toEqual([])
    await question.getByRole("button", { name: "Restore", exact: true }).tap()
    const conflict = page.getByRole("dialog", { name: /already exists/ })
    await expect(conflict.getByText(file.originalPath, { exact: true })).toBeInViewport()
    await expect(conflict).toContainText("puts what is there in the Trash")
    expect(restores()).toEqual([{ id: file.id }])
    await conflict.getByRole("button", { name: "Keep both" }).tap()
    await expect(page.getByText("The Trash is empty")).toBeVisible()
    expect(restores()).toEqual([{ id: file.id }, { id: file.id, conflict: "keep" }])
  })

  test("only Details can permanently delete one item, even with duplicate names", async ({
    page,
  }) => {
    const first = trashItem("a1", "hosts")
    const second = trashItem("b2", "hosts", { originalPath: "/etc/hosts" })
    const { calls, trash } = await mockServer(page, { trash: [first, second] })
    await page.goto("/files/trash")
    await trashList(page).getByRole("button", { name: "Details for hosts" }).last().tap()
    const sheet = details(page)
    await expect(sheet.getByText(second.originalPath, { exact: true })).toBeVisible()
    await expect(sheet.getByRole("button", { name: "Empty Trash" })).toHaveCount(0)
    await sheet.getByRole("button", { name: "Delete permanently" }).tap()
    const question = page.getByRole("dialog", { name: "Delete permanently" })
    await expect(question.getByText("hosts", { exact: true })).toBeVisible()
    await expect(question).toContainText(second.originalPath)
    await expect(question).not.toContainText(first.originalPath)
    await expect(question).toContainText("cannot be restored")
    expect(calls.filter((c) => c.method === "DELETE")).toEqual([])
    await question.getByRole("button", { name: "Delete permanently" }).tap()
    await expect(sheet).toBeHidden()
    await expect(trashList(page).getByRole("listitem")).toHaveCount(1)
    expect(trash).toEqual([first])
    expect(
      calls.filter((c) => c.method === "DELETE").map((c) => [c.path, c.query.get("id")]),
    ).toEqual([["/files/trash/item", second.id]])
  })

  for (const result of ["denied", "short"] as const) {
    test(`Empty Trash refreshes remaining items after a ${result} result`, async ({ page }) => {
      await mockServer(page, {
        trash: [trashItem("a1", "one.txt"), trashItem("b2", "two.txt")],
        partialEmpty: result,
      })
      await page.goto("/files/trash")
      await expect(page.getByTestId("trash-summary")).toContainText("2 items")
      await expect(page.getByRole("button", { name: "Empty Trash" })).toHaveCount(0)
      await trashMenu(page).tap()
      await page.getByRole("menuitem", { name: "Empty Trash" }).tap()
      const question = page.getByRole("dialog", { name: "Empty Trash" })
      await expect(question).toContainText("2 items")
      await question.getByRole("button", { name: "Empty Trash" }).tap()
      await expect(question).toBeHidden()
      const message =
        result === "denied" ? "Could not empty the Trash" : "Deleted 1 item permanently"
      await expect(page.getByText(message, { exact: true })).toBeVisible()
      await expect(page.getByTestId("trash-summary")).toContainText("1 item")
      const remaining = trashList(page).getByRole("listitem")
      await expect(remaining).toHaveCount(1)
      await expect(remaining.getByRole("button", { name: "two.txt", exact: true })).toBeVisible()
      await expect(page.getByText("Emptied the Trash")).toHaveCount(0)
    })
  }

  for (const capabilities of [["read"], ["read", "file.write"], ["read", "destructive"]]) {
    test(`a deep link respects the original path and permissions for ${capabilities.join(", ")}`, async ({
      page,
    }) => {
      const lost = trashItem("a1", "unrecorded", { originalPath: "" })
      const { calls } = await mockServer(page, { trash: [lost, trashItem("b2", "notes.md")] })
      await page.route("**/api/v1/auth/session", (route) => json(route, { ...user, capabilities }))
      await page.goto(`/files/trash?item=${lost.id}`)
      const sheet = details(page)
      await expect(sheet).toContainText("not recorded")
      await expect(sheet.getByRole("button", { name: "Restore" })).toHaveCount(0)
      const destructive = capabilities.includes("destructive")
      await expect(sheet.getByRole("button", { name: "Delete permanently" })).toHaveCount(
        destructive ? 1 : 0,
      )
      await sheet.getByRole("button", { name: "Done" }).tap()
      await expect(sheet).toBeHidden()
      const list = trashList(page)
      await expect(list.getByRole("button", { name: "Restore unrecorded" })).toHaveCount(0)
      await expect(list.getByRole("button", { name: "Restore notes.md" })).toHaveCount(
        capabilities.includes("file.write") ? 1 : 0,
      )
      await trashMenu(page).tap()
      await expect(page.getByRole("menuitem", { name: "Refresh" })).toBeVisible()
      await expect(page.getByRole("menuitem", { name: "Empty Trash" })).toHaveCount(
        destructive ? 1 : 0,
      )
      expect(calls.filter((c) => c.path.startsWith("/files/trash"))).toEqual([])
    })
  }
})

test("Find says how old the index is that answered it", async ({ page }) => {
  await mockServer(page, { findIndex: { ageSeconds: 2 * 60 * 60, complete: true } })
  await openFiles(page)
  await page.keyboard.press("Control+p")
  const palette = page.getByRole("dialog")
  await palette.getByRole("combobox").fill("notes")
  await expect(palette.getByText("notes-archive.md")).toBeVisible()
  await expect(palette.getByRole("status")).toContainText("index from 2 hours ago")
})

// Screenshots for review, only when asked for: JD_TRASH_SHOTS=<folder>.
const shots = process.env.JD_TRASH_SHOTS
for (const width of [1440, 390]) {
  test(`screenshots of the Trash and its flows at ${width}px`, async ({ page }) => {
    test.skip(!shots, "screenshots only when JD_TRASH_SHOTS names a folder")
    await page.setViewportSize({ width, height: 900 })
    await mockServer(page, {
      trash: [
        trashItem("a1", "nginx.conf"),
        trashItem("b2", "old-release", {
          isDir: true,
          mode: "drwxr-xr-x",
          modeOctal: "0755",
          replaced: true,
          size: 5 * 1024 * 1024,
          deletedAt: iso(now - 3 * DAY),
          expiresAt: iso(now + 27 * DAY),
        }),
        trashItem("c3", "backup.tar.gz", { size: 812 * 1024 * 1024, deletedBy: "deploy" }),
      ],
      findIndex: { ageSeconds: 2 * 60 * 60, complete: true },
    })
    await openFiles(page)
    if (width < 1024) {
      await row(page, "notes.md").locator("[data-file-name]").click()
    } else {
      await row(page, "notes.md").click()
    }
    await page.keyboard.press("Delete")
    await expect(page.getByRole("dialog")).toBeVisible()
    await stillFrame(page)
    await page.screenshot({ path: `${shots}/confirm-${width}.png` })
    await page.getByRole("dialog").getByRole("button", { name: "Move to Trash" }).click()
    await expect(page.getByText("Moved notes.md to the Trash")).toBeVisible()
    await stillFrame(page)
    await page.screenshot({ path: `${shots}/undo-notice-${width}.png` })
    await page.goto("/files/trash")
    await expect(trashRows(page, width)).toHaveCount(4)
    await stillFrame(page)
    await page.screenshot({ path: `${shots}/trash-${width}.png` })
    await trashRows(page, width)
      .filter({ hasText: "old-release" })
      .getByRole("button", { name: "old-release", exact: true })
      .click()
    await expect(page.getByText(/Deleted 3 days ago/)).toBeVisible()
    await stillFrame(page)
    await page.screenshot({ path: `${shots}/trash-details-${width}.png` })
    if (width < 1024) {
      await details(page).getByRole("button", { name: "Done" }).click()
      await page
        .getByRole("navigation", { name: "Trash" })
        .getByRole("button", { name: "Places" })
        .click()
      await page.screenshot({ path: `${shots}/trash-places-${width}.png` })
    }
    await openFiles(page)
    await page.keyboard.press("Control+p")
    await page.getByRole("dialog").getByRole("combobox").fill("notes")
    await expect(page.getByRole("dialog").getByRole("status")).toContainText("index from")
    await stillFrame(page)
    await page.screenshot({ path: `${shots}/find-${width}.png` })
  })
}
