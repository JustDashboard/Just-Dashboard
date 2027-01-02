import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import { frameFoot, tabBar } from "./phone-frame"
import { expectPressBox, expectPressBoxes } from "./press-box"
import {
  expect,
  test,
  type Locator,
  type Page,
  type Route,
  type WebSocketRoute,
} from "@playwright/test"
import { createHash } from "node:crypto"
import { snapshot as hostSnapshot, storageBox } from "./host-fixture"
import { heldResponse, recordProgress } from "./progress-recording"
import { risen } from "./risen"
import { navigationButton } from "./navigation-button"

test.use({
  video:
    process.env.JD_FILES_SEARCH_VIDEO === "1" || process.env.JD_FILES_INTERACTIONS_VIDEO === "1"
      ? { mode: "on", size: { width: 1280, height: 960 } }
      : "off",
})

/**
 * The file manager as a person meets it, against a mocked API.
 *
 * The claims the redesign rests on, each of which a type check cannot make:
 *
 *   the sidebar is a fixed list of homes, starred folders, the server's own
 *   places and recent folders — one line each, named for what they hold —
 *   that stays put while the listing walks into folders;
 *
 *   there is no page header: the page's commands are in the workbench's
 *   strip, and a folder's colour is picked there and in the inspector, drawn
 *   everywhere the folder is, and stored on the server;
 *
 *   a picture is visible as itself in the listing, and Space opens it full
 *   screen with the folder's other files an arrow away;
 *
 *   a right-click on a row offers that row's verbs and a right-click on the
 *   space between rows offers the folder's;
 *
 *   an upload whose name is taken asks before anything is written, and "keep
 *   both" sends a numbered name with overwrite off.
 */

const now = new Date().toISOString()
const home = "/home/operator"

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
    lastLoginAt: now,
    createdAt: now,
  },
}

// A 1×1 transparent PNG, which is all a thumbnail needs to prove it loaded.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
)

function entry(name: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    path: `${home}/${name}`,
    size: 0,
    mode: "-rw-r--r--",
    modeOctal: "0644",
    isDir: false,
    isSymlink: false,
    modified: now,
    owner: "operator",
    group: "operator",
    uid: 1000,
    gid: 1000,
    ...overrides,
  }
}

const entries = [
  entry("photos", { isDir: true, mode: "drwxr-xr-x", modeOctal: "0755" }),
  entry("site", { isDir: true, mode: "drwxr-xr-x", modeOctal: "0755" }),
  entry("logo.png", { size: png.length }),
  entry("clip.mp4", { size: 4096 }),
  entry("notes.md", { size: 12, mimeHint: "markdown" }),
]

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
}

async function mockPicture(page: Page, width = 80, height = 40, fill = "red") {
  const picture = await page.evaluate(
    ({ width, height, fill }) => {
      const canvas = document.createElement("canvas")
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext("2d")!
      ctx.fillStyle = fill
      ctx.fillRect(0, 0, width, height)
      return canvas.toDataURL().split(",")[1]
    },
    { width, height, fill },
  )
  const body = Buffer.from(picture, "base64")
  const revision = createHash("sha256").update(body).digest("hex")
  await page.route("**/api/v1/files/raw**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      headers: { "X-JD-Content-Revision": revision },
      body,
    }),
  )
  return revision
}

/** The labels the mocked server holds, which a test can change as the real one would. */
async function mockFiles(
  page: Page,
  colours: Record<string, string> = { [`${home}/photos`]: "red" },
  palette: { defaultColour?: string } = {},
) {
  await page.routeWebSocket("**/api/v1/system/stream**", (socket) => socket.close())
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    if (path === "/auth/session") return json(route, user)
    if (path === "/updates/self") return json(route, { current: "0.6.7", latest: "0.6.7" })
    if (path === "/files/places") {
      return json(route, {
        home,
        roots: ["/"],
        places: [
          { name: "operator", path: home, kind: "home", hint: "Where this dashboard starts" },
          { name: "/", path: "/", kind: "root", hint: "Permitted root" },
          { name: "Configuration", path: "/etc", kind: "notable", hint: "System configuration" },
          { name: "Logs", path: "/var/log", kind: "notable", hint: "Log files" },
        ],
        bookmarks: [{ path: `${home}/photos`, name: "photos" }],
        colours,
        defaultColour: palette.defaultColour,
      })
    }
    if (path === "/files/list") {
      const dir = url.searchParams.get("path") ?? home
      if (dir === home) return json(route, { path: home, parent: "/home", entries, roots: ["/"] })
      return json(route, {
        path: dir,
        parent: dir.split("/").slice(0, -1).join("/") || "/",
        entries: [],
        roots: ["/"],
      })
    }
    if (path === "/files/raw") {
      // A video's bytes are never answered: the poster stays mounted, waiting,
      // which is the state the listing is in for a real recording too until
      // its first frame arrives. Answering with a PNG would make the element
      // error and fall back to the icon, which is also correct but not what
      // this test is about.
      if ((url.searchParams.get("path") ?? "").endsWith(".mp4")) return new Promise(() => undefined)
      return route.fulfill({
        status: 200,
        contentType: "image/png",
        headers: { "X-JD-Content-Revision": createHash("sha256").update(png).digest("hex") },
        body: png,
      })
    }
    if (path === "/files/preview") {
      const target = url.searchParams.get("path") ?? ""
      const name = target.split("/").pop() ?? ""
      const base = {
        path: target,
        name,
        modified: now,
        modeOctal: "0644",
        owner: "operator",
        group: "operator",
      }
      if (name === "logo.png") {
        return json(route, {
          ...base,
          kind: "image",
          mime: "image/png",
          size: png.length,
          editable: false,
          width: 1,
          height: 1,
        })
      }
      if (name === "notes.md") {
        return json(route, {
          ...base,
          kind: "text",
          size: 12,
          editable: true,
          language: "markdown",
          text: "# Notes\nhello\n",
          lines: 2,
        })
      }
      if (name === "clip.mp4") {
        return json(route, {
          ...base,
          kind: "video",
          mime: "video/mp4",
          size: 4096,
          editable: false,
        })
      }
      return json(route, { ...base, kind: "dir", size: 0, editable: false, childCount: 0 })
    }
    if (path === "/files/upload") {
      return json(route, { uploaded: ["x"], path: url.searchParams.get("path") }, 201)
    }
    if (path === "/files/read")
      return json(route, {
        path: url.searchParams.get("path"),
        content: "# Notes\nhello\n",
        size: 14,
        language: "markdown",
        binary: false,
        modeOctal: "0644",
      })
    if (path === "/files/write") return json(route, { ok: true })
    if (path === "/files/find")
      return json(route, {
        root: home,
        hits: [],
        truncated: false,
        visited: 5,
        elapsedMs: 2,
      })
    if (path === "/files/search")
      return json(route, {
        hits: [],
        truncated: false,
        visited: 5,
        unreadable: 0,
        elapsedMs: 2,
      })
    if (path === "/files/colours/default") {
      palette.defaultColour = route.request().postDataJSON().colour
      for (const target of Object.keys(colours)) delete colours[target]
      return json(route, { defaultColour: palette.defaultColour, colours })
    }
    if (path === "/files/colours") {
      const { path: target, colour } = route.request().postDataJSON()
      if (colour) colours[target] = colour
      else delete colours[target]
      return json(route, { colours })
    }
    return json(route, [])
  })
}

/** The page, with its listing on screen. Not `networkidle`: a video poster's request is left pending on purpose. */
async function openFiles(page: Page) {
  await page.goto("/files")
  await page.locator("tr[data-entry-path]").first().waitFor()
}

for (const touch of [false, true]) {
  test.describe(touch ? "checksum on a phone" : "checksum at a desk", () => {
    test.use({
      viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      hasTouch: touch,
    })

    test("the checksum copies the full digest without its algorithm or a form submit", async ({
      page,
      context,
    }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"])
      await mockFiles(page)
      const sum = "0123456789abcdef".repeat(4)
      const path = `${home}/notes.md`
      await page.route("**/api/v1/files/checksum**", (route) =>
        json(route, { path, algo: "sha256", sum, size: 12 }),
      )
      await openFiles(page)
      const row = page.locator(`tr[data-entry-path='${path}']`)
      if (touch) {
        await row.locator("[data-file-name]").tap()
        await page
          .getByRole("navigation", { name: "Files", exact: true })
          .getByRole("button", { name: "Details", exact: true })
          .tap()
      } else {
        await row.click()
      }
      await page.getByRole("button", { name: "Checksum", exact: true }).click()
      const checksum = page.getByRole("button", { name: `Copy sha256 ${sum}`, exact: true })
      await expect(checksum).toHaveAttribute("type", "button")
      await expect(checksum).toContainText(sum)
      if (touch) {
        await checksum.scrollIntoViewIfNeeded()
        await expectPressBox(checksum)
        await checksum.tap()
      } else {
        await checksum.click()
      }
      await expect(page.getByText("Checksum copied", { exact: true })).toBeVisible()
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(sum)
    })
  })
}

test.describe("native Files interactions", () => {
  const item = (page: Page, name: string) => page.locator(`[data-entry-path='${home}/${name}']`)
  const folderPath = (page: Page) => new URL(page.url()).searchParams.get("path")

  test("the shell and the file manager share their first places reading", async ({ page }) => {
    await mockFiles(page)
    let places = 0
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/v1/files/places") places++
    })
    await openFiles(page)
    await expect(item(page, "photos")).toBeVisible()
    expect(places).toBe(1)
  })

  test("folder history ends at the prior page and deep links survive a fresh tab", async ({
    page,
    context,
  }) => {
    await mockFiles(page)
    await page.goto(`/files/editor?path=${encodeURIComponent(`${home}/notes.md`)}`)
    await expect(page.getByText("notes.md", { exact: true }).first()).toBeVisible()
    await page.goto(`/files?path=${encodeURIComponent(home)}`)
    await expect(item(page, "photos")).toBeVisible()
    await item(page, "photos").locator("[data-file-name]").dblclick()
    const address = page.url()
    await page.goBack()
    await expect(item(page, "photos")).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/files\/editor\?/)
    const fresh = await context.newPage()
    await mockFiles(fresh)
    await fresh.goto(address)
    await expect(
      fresh.getByRole("button", { name: "Folders in " + home + "/photos" }),
    ).toBeVisible()
    await expect(fresh.getByRole("button", { name: "Back to previous folder" })).toBeDisabled()
    await fresh.close()
  })

  test("browser and toolbar history traverse folders, survive reload and branch after Back", async ({
    page,
  }) => {
    await mockFiles(page)
    await openFiles(page)
    await expect.poll(() => folderPath(page)).toBe(home)
    await expect(page.getByRole("button", { name: "Back to previous folder" })).toBeDisabled()
    await item(page, "photos").locator("[data-file-name]").dblclick()
    await expect.poll(() => folderPath(page)).toBe(`${home}/photos`)
    await page.getByRole("button", { name: "Go to parent folder" }).click()
    await expect.poll(() => folderPath(page)).toBe(home)
    await page.goBack()
    await expect.poll(() => folderPath(page)).toBe(`${home}/photos`)
    await expect(page.getByRole("button", { name: "Forward to next folder" })).toBeEnabled()
    await page.reload()
    await expect(page.getByRole("button", { name: "Forward to next folder" })).toBeEnabled()
    await page.getByRole("button", { name: "Forward to next folder" }).click()
    // Retained rows can still describe the previous folder during native traversal.
    await expect.poll(() => folderPath(page)).toBe(home)
    await expect(item(page, "site")).toBeVisible()
    await page.keyboard.press("Alt+ArrowLeft")
    await expect.poll(() => folderPath(page)).toBe(`${home}/photos`)
    await page.keyboard.press("Alt+ArrowRight")
    await expect.poll(() => folderPath(page)).toBe(home)
    await expect(item(page, "site")).toBeVisible()
    await page.keyboard.press("Meta+[")
    await expect.poll(() => folderPath(page)).toBe(`${home}/photos`)
    await page.keyboard.press("Meta+]")
    await expect.poll(() => folderPath(page)).toBe(home)
    await expect(item(page, "site")).toBeVisible()
    await page.getByRole("button", { name: "Back to previous folder" }).click()
    await expect.poll(() => folderPath(page)).toBe(`${home}/photos`)
    await page.getByRole("navigation", { name: "Places" }).locator("button[title='/etc']").click()
    await expect.poll(() => folderPath(page)).toBe("/etc")
    await expect(page.getByRole("button", { name: "Forward to next folder" })).toBeDisabled()
    const length = await page.evaluate(() => history.length)
    await page
      .getByRole("button", { name: "Folders in /etc" })
      .locator("..")
      .getByRole("button", { name: "etc", exact: true })
      .click()
    expect(await page.evaluate(() => history.length)).toBe(length)
  })

  test("Back restores selection, active item, scroll and keyboard focus", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockFiles(page)
    const many = [
      ...entries,
      ...Array.from({ length: 80 }, (_, i) => entry(`file-${String(i).padStart(3, "0")}.txt`)),
    ]
    await page.route("**/api/v1/files/list**", async (route) => {
      const dir = new URL(route.request().url()).searchParams.get("path") ?? home
      await json(route, {
        path: dir,
        parent: home,
        roots: ["/"],
        entries: dir === home ? many : [entry("other.txt", { path: `${dir}/other.txt` })],
      })
    })
    await openFiles(page)
    await item(page, "file-060.txt").getByRole("checkbox").click()
    const scroll = page.locator("[data-file-listing] [data-slot='table-container']")
    const before = await scroll.evaluate((el) => el.scrollTop)
    expect(before).toBeGreaterThan(500)
    await page
      .getByRole("navigation", { name: "Places" })
      .locator(`button[title='${home}/photos']`)
      .click()
    await expect.poll(() => folderPath(page)).toBe(`${home}/photos`)
    // Selecting in this folder makes Back recover the previous selection from its saved visit.
    await item(page, "photos/other.txt").getByRole("checkbox").click()
    await page.getByRole("region", { name: "Folder contents" }).focus()
    await page.goBack()
    await expect(item(page, "file-060.txt").getByRole("checkbox")).toBeChecked()
    await expect(page.getByRole("heading", { name: "file-060.txt" })).toBeVisible()
    await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBe(before)
    await expect(item(page, "file-060.txt")).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(item(page, "file-061.txt")).toBeFocused()
    await item(page, "file-061.txt").getByRole("checkbox").click()
    await expect(item(page, "file-060.txt").getByRole("checkbox")).toBeChecked()
    await expect(item(page, "file-061.txt").getByRole("checkbox")).toBeChecked()
  })

  test("refresh, find, hidden files, new folder and Escape belong to Files", async ({ page }) => {
    await mockFiles(page)
    await openFiles(page)
    let reads = 0
    page.on("request", (request) => {
      if (request.url().includes("/files/list?")) reads++
    })
    await page.evaluate(() => {
      document.documentElement.dataset.filesAlive = "yes"
    })
    await page.getByRole("region", { name: "Folder contents" }).focus()
    for (const key of ["Control+r", "Meta+r", "F5"]) {
      const before = reads
      await page.keyboard.press(key)
      await expect.poll(() => reads).toBeGreaterThan(before)
      expect(await page.evaluate(() => document.documentElement.dataset.filesAlive)).toBe("yes")
    }
    await page.keyboard.press("Control+f")
    await expect(page.getByRole("dialog", { name: "Find files" })).toBeVisible()
    await page.keyboard.press("Escape")
    await page.getByRole("region", { name: "Folder contents" }).focus()
    const hidden = page.waitForRequest(
      (request) =>
        request.url().includes("/files/list?") &&
        new URL(request.url()).searchParams.get("hidden") === "true",
    )
    await page.keyboard.press("Control+Shift+.")
    await hidden
    await page.keyboard.press("Control+Shift+n")
    await expect(page.getByRole("dialog", { name: "New folder" })).toBeVisible()
    await page.keyboard.press("Escape")
    await item(page, "notes.md").locator("[data-file-name]").click()
    await page.keyboard.press("Control+x")
    await expect(page.getByLabel("Forget the clipboard")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByLabel("Forget the clipboard")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByLabel("Forget the clipboard")).toHaveCount(0)
  })

  test("path inputs, menus, dialogs and the app rail keep their own keys", async ({ page }) => {
    await mockFiles(page)
    await openFiles(page)
    await page.getByRole("region", { name: "Folder contents" }).focus()
    await page.keyboard.press("Control+l")
    const input = page.getByRole("textbox", { name: "Folder path" })
    await expect(input).toBeFocused()
    await input.fill("/var/www/a b")
    await page.keyboard.press("Backspace")
    await expect(input).toHaveValue("/var/www/a ")
    await page.keyboard.press("Control+a")
    expect(
      await input.evaluate((el: HTMLInputElement) => el.selectionEnd! - el.selectionStart!),
    ).toBe("/var/www/a ".length)
    await page.keyboard.press("Escape")
    expect(folderPath(page)).toBe(home)
    await item(page, "photos").click({ button: "right" })
    await page.keyboard.press("Control+l")
    await expect(input).toHaveCount(0)
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "Files shortcuts" }).click()
    await page.keyboard.press("Backspace")
    expect(folderPath(page)).toBe(home)
    await expect(page.getByRole("dialog", { name: "Files shortcuts" })).toBeVisible()
    await page.keyboard.press("Escape")
    const rail = page.locator("[data-sidebar='sidebar']").first()
    const railButton = rail.getByRole("link").first()
    await railButton.focus()
    const prevented = await railButton.evaluate((el) => {
      const event = new KeyboardEvent("keydown", {
        key: "a",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      el.dispatchEvent(event)
      return event.defaultPrevented
    })
    expect(prevented).toBe(false)
    await expect(item(page, "photos").getByRole("checkbox")).not.toBeChecked()
  })

  test("name typing and tile arrows work from the item name and wrapper", async ({ page }) => {
    await mockFiles(page)
    await openFiles(page)
    await page.getByRole("region", { name: "Folder contents" }).focus()
    await page.keyboard.type("ph")
    await expect(item(page, "photos")).toBeFocused()
    await item(page, "photos").locator("[data-file-name]").focus()
    await page.keyboard.press("Shift+ArrowDown")
    await expect(item(page, "site")).toBeFocused()
    await expect(item(page, "photos").getByRole("checkbox")).toBeChecked()
    await expect(item(page, "site").getByRole("checkbox")).toBeChecked()
    await page.keyboard.press("Escape")
    await item(page, "notes.md").locator("[data-file-name]").focus()
    await page.keyboard.press("ArrowUp")
    await expect(item(page, "logo.png")).toBeFocused()
    await page.getByRole("radio", { name: "Tiles", exact: true }).click()
    await page.getByRole("region", { name: "Folder contents" }).focus()
    await page.keyboard.press("Home")
    await expect(item(page, "photos")).toBeFocused()
    await page.keyboard.press("ArrowRight")
    await expect(item(page, "site")).toBeFocused()
    await page.keyboard.press("Control+Space")
    await expect(item(page, "site").getByRole("checkbox")).toBeChecked()
    const columns = await page
      .locator("[data-file-grid]")
      .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length)
    await page.keyboard.press("Home")
    await page.keyboard.press("ArrowDown")
    const ordered = await page
      .locator("[data-entry-path]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-entry-path")))
    await expect(
      page.locator(`[data-entry-path='${ordered[Math.min(columns, ordered.length - 1)]}']`),
    ).toBeFocused()
    await page.keyboard.press("Home")
    await page.keyboard.press("Enter")
    await expect.poll(() => folderPath(page)).toBe(`${home}/photos`)
    // The address changes before the page has followed it. A key pressed in
    // between is read against the folder being left, so Backspace went up from
    // there instead; on a slow machine that failed this test.
    await expect(page.getByRole("button", { name: "Folders in " + home + "/photos" })).toBeVisible()
    await page.keyboard.press("Backspace")
    await expect(item(page, "photos")).toBeFocused()
  })

  // A switch between the details view and tiles changes nothing the listing lists, so the keys
  // read the view as it is drawn rather than as it was when the folder last changed: → steps to
  // the next tile in tiles and opens the active folder in the details view.
  test("the first arrow after a switch between details and tiles moves as the new view does", async ({
    page,
  }) => {
    await mockFiles(page)
    await openFiles(page)
    await item(page, "photos").locator("[data-file-name]").focus()
    await page.getByRole("radio", { name: "Tiles", exact: true }).click()
    await expect(page.locator("[data-file-grid]")).toBeVisible()
    // The listing's own focus, which changes nothing it lists: photos is still the active entry.
    await page.getByRole("region", { name: "Folder contents" }).focus()
    await page.keyboard.press("ArrowRight")
    await expect(item(page, "site")).toBeFocused()
    expect(folderPath(page)).toBe(home)
    await page.getByRole("radio", { name: "Details", exact: true }).click()
    await expect(page.locator("tr[data-entry-path]").first()).toBeVisible()
    await page.getByRole("region", { name: "Folder contents" }).focus()
    await page.keyboard.press("ArrowRight")
    await expect.poll(() => folderPath(page)).toBe(`${home}/site`)
  })

  // The editor's tree reads every open folder again when the hidden toggle changes how folders
  // are read, not only its root: an open folder kept its old contents otherwise.
  test("showing hidden files in the editor's tree reads its open folders again", async ({
    page,
  }) => {
    await mockFiles(page)
    await page.route("**/api/v1/files/list**", (route) => {
      const url = new URL(route.request().url())
      const dir = url.searchParams.get("path") ?? home
      const hidden = url.searchParams.get("hidden") === "true"
      const inside = (name: string) => entry(name, { path: `${home}/photos/${name}` })
      const listed =
        dir === home
          ? [...entries, ...(hidden ? [entry(".profile")] : [])]
          : dir === `${home}/photos`
            ? [inside("beach.png"), ...(hidden ? [inside(".album")] : [])]
            : []
      return json(route, { path: dir, parent: home, entries: listed, roots: ["/"] })
    })
    await page.goto(`/files/editor?path=${encodeURIComponent(`${home}/notes.md`)}`)
    const tree = page.getByRole("complementary", { name: "File explorer" })
    await tree.getByRole("button", { name: "photos", exact: true }).click()
    await expect(tree.getByText("beach.png", { exact: true })).toBeVisible()
    await expect(tree.getByText(".album", { exact: true })).toHaveCount(0)
    // The listing can refresh before the menu finishes closing. Hold its exit
    // so the next press always exercises that overlap, even on a slow worker.
    const pause = await page.addStyleTag({
      content:
        '[data-slot="dropdown-menu-content"][data-state="closed"] { animation-play-state: paused }',
    })
    const more = tree.getByRole("button", { name: "More for this folder" })
    const hidden = page.getByRole("menuitemcheckbox", { name: "Show hidden files" })
    await more.click()
    await hidden.click()
    await expect(tree.getByText(".profile", { exact: true })).toBeVisible()
    await expect(tree.getByText(".album", { exact: true })).toBeVisible()
    await expect(page.locator("[data-slot=dropdown-menu-content]")).toHaveAttribute(
      "data-state",
      "closed",
    )
    await more.click()
    await expect(more).toHaveAttribute("aria-expanded", "true")
    await expect(hidden).toBeChecked()
    await pause.evaluate((style) => style.parentNode?.removeChild(style))
    await page.getByRole("menuitem", { name: "New folder here" }).click()
    const name = tree.getByPlaceholder("folder name")
    await expect(name).toBeFocused()
    await name.press("Escape")
    await expect(name).toBeHidden()
  })

  test("restricted roots disable parent navigation and readonly shortcuts never write", async ({
    page,
  }) => {
    await mockFiles(page)
    await page.route("**/api/v1/auth/session", (route) =>
      json(route, { ...user, capabilities: ["read"] }),
    )
    await page.route("**/api/v1/files/list**", (route) =>
      json(route, { path: home, parent: "/home", roots: [home], entries }),
    )
    const writes: string[] = []
    page.on("request", (request) => {
      if (request.method() !== "GET" && request.url().includes("/files/"))
        writes.push(request.url())
    })
    await openFiles(page)
    await expect(page.getByRole("button", { name: "Go to parent folder" })).toBeDisabled()
    await item(page, "notes.md").locator("[data-file-name]").click()
    for (const key of ["Backspace", "Alt+ArrowUp", "Control+Shift+n", "F2", "Delete", "Control+x"])
      await page.keyboard.press(key)
    expect(folderPath(page)).toBe(home)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    expect(writes).toEqual([])
  })

  test("record the Files workflow at desktop and phone widths", async ({ page }) => {
    const pause = async () => {
      // Fixed wait: paces the Files interactions recording for whoever watches it.
      if (process.env.JD_FILES_INTERACTIONS_VIDEO === "1") await page.waitForTimeout(700)
    }
    await page.setViewportSize({ width: 1280, height: 960 })
    await mockFiles(page)
    await openFiles(page)
    await pause()
    await page.getByRole("region", { name: "Folder contents" }).focus()
    await page.keyboard.type("ph", { delay: 140 })
    await page.keyboard.press("Enter")
    await expect.poll(() => folderPath(page)).toBe(`${home}/photos`)
    await pause()
    await page.keyboard.press("Alt+ArrowLeft")
    await expect(item(page, "photos")).toBeFocused()
    await pause()
    await page.getByRole("radio", { name: "Tiles", exact: true }).click()
    await page.getByRole("region", { name: "Folder contents" }).focus()
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("Control+Space")
    await expect(page.getByRole("toolbar", { name: "Selection actions" }).locator("..")).toHaveCSS(
      "opacity",
      "1",
    )
    await page.screenshot({ path: "test-results/files-native-desktop.png", animations: "disabled" })
    await pause()
    await page.keyboard.press("Control+f")
    await expect(page.getByRole("dialog", { name: "Find files" })).toBeVisible()
    await pause()
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "Files shortcuts" }).click()
    await expect(page.getByRole("dialog", { name: "Files shortcuts" })).toHaveCSS("opacity", "1")
    await page.screenshot({
      path: "test-results/files-native-shortcuts.png",
      animations: "disabled",
    })
    await pause()
    await page.keyboard.press("Escape")
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ reducedMotion: "reduce" })
    // A phone's strip keeps the way back; the way forward is a word in More.
    await expect(page.getByRole("button", { name: "Forward to next folder" })).toBeHidden()
    await page.getByRole("button", { name: "More", exact: true }).click()
    await page.getByRole("menuitem", { name: "Forward", exact: true }).click()
    await expect.poll(() => folderPath(page)).toBe(`${home}/photos`)
    await pause()
    await page.getByRole("button", { name: "Back to previous folder" }).click()
    await expect(item(page, "photos")).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: "test-results/files-native-phone.png", animations: "disabled" })
    await pause()
  })

  test("navigation and shortcut help fit a small phone and landscape", async ({ page }) => {
    await mockFiles(page)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await openFiles(page)
    for (const size of [
      { width: 375, height: 667 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(size)
      await expect(page.getByRole("button", { name: "Back to previous folder" })).toBeVisible()
      const more = page.getByRole("button", { name: "More", exact: true })
      if (size.width === 375) {
        await more.click()
        await expect(
          page.getByRole("menuitem", { name: "Parent folder", exact: true }),
        ).toBeVisible()
        await page.keyboard.press("Escape")
        await expect(more).toBeFocused()
      } else {
        await expect(page.getByRole("button", { name: "Go to parent folder" })).toBeVisible()
        await expect(more).toBeHidden()
      }
      await page.getByRole("button", { name: "Files shortcuts" }).click()
      const dialog = page.getByRole("dialog", { name: "Files shortcuts" })
      await expect(dialog).toBeVisible()
      const box = await dialog.boundingBox()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.y).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(size.width)
      expect(box!.y + box!.height).toBeLessThanOrEqual(size.height)
      await dialog.getByRole("button", { name: "Close", exact: true }).click()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
  })
})

test("a folder's menu offers a shell there only to an account the terminal lets in", async ({
  page,
}) => {
  // The terminal refuses an account without its capability: the menu offered
  // a way in that went nowhere, to a read-only account and to one whose role
  // leaves the shell out.
  await mockFiles(page)
  const folder = page.locator(`[data-entry-path='${home}/photos']`)
  const menu = page.getByRole("menu")
  const shell = menu.getByRole("menuitem", { name: "Open a shell here" })
  await openFiles(page)
  await folder.click({ button: "right" })
  await expect(menu.getByRole("menuitem", { name: "Open in Git" })).toBeVisible()
  await expect(shell).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(menu).toHaveCount(0)

  for (const capabilities of [
    ["read"],
    user.capabilities.filter((capability) => capability !== "terminal"),
  ]) {
    await page.route("**/api/v1/auth/session", (route) => json(route, { ...user, capabilities }))
    await openFiles(page)
    await folder.click({ button: "right" })
    await expect(menu.getByRole("menuitem", { name: "Open in Git" })).toBeVisible()
    await expect(shell).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(menu).toHaveCount(0)
  }
})

test("Pause animations reaches a page already open: the selection bar arrives still", async ({
  page,
}) => {
  // The page's motion read the pause once, when it mounted, so turning it on
  // from the account menu left the bar gliding in until a reload.
  await mockFiles(page)
  await openFiles(page)
  const actions = page.locator("[data-file-actions]")
  // Every frame of a glide inside the bar's corner: a style the motion
  // library writes on its way (a slide, a fade), or an animation it hands the
  // browser. Recorded as they start, so a busy machine cannot miss one.
  await actions.evaluate((corner) => {
    const seen: string[] = []
    const animate = Element.prototype.animate
    Element.prototype.animate = function (this: Element, keyframes, options) {
      const ms = typeof options === "number" ? options : Number(options?.duration ?? 0)
      if (corner.contains(this) && ms > 16) seen.push(`animation of ${ms}ms`)
      return animate.call(this, keyframes, options)
    }
    new MutationObserver((records) => {
      for (const record of records) {
        const { transform, opacity } = (record.target as HTMLElement).style
        if ((transform && transform !== "none") || (opacity && opacity !== "1"))
          seen.push(`style ${transform} ${opacity}`)
      }
    }).observe(corner, { subtree: true, attributes: true, attributeFilter: ["style"] })
    ;(window as unknown as { glides: string[] }).glides = seen
  })
  const glides = () => page.evaluate(() => (window as unknown as { glides: string[] }).glides)
  const bar = page.getByRole("toolbar", { name: "Selection actions" })
  const select = page.locator(`[data-entry-path='${home}/notes.md']`).getByRole("checkbox")

  // Moving, the bar glides in, and the record sees it.
  await select.click()
  await expect(bar).toBeVisible()
  await expect.poll(glides).not.toEqual([])
  await page.getByRole("button", { name: "Clear the selection", exact: true }).click()
  await expect(bar).toHaveCount(0)

  // Paused from the account menu, with the page as it was: no reload.
  await page.getByRole("button", { name: /account menu/ }).click()
  const item = page.getByRole("menuitemcheckbox", { name: "Pause animations", exact: true })
  await item.click()
  await expect(item).toHaveAttribute("aria-checked", "true")
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)
  await page.evaluate(() => ((window as unknown as { glides: string[] }).glides.length = 0))

  await select.click()
  await expect(bar).toBeVisible()
  // Long enough for the 160ms glide it used to take, and then some.
  // Fixed wait for a non-event: the bar does not glide in.
  await page.waitForTimeout(400)
  expect(await glides()).toEqual([])
})

test("large listings retain find, selection and keyboard menu focus", async ({ page }) => {
  test.setTimeout(90_000)
  await mockFiles(page)
  const many = Array.from({ length: 500 }, (_, i) =>
    entry(`large-${String(i).padStart(4, "0")}.txt`),
  )
  await page.route("**/api/v1/files/list**", (route) =>
    json(route, { path: home, parent: "/home", entries: many, roots: ["/"] }),
  )
  await openFiles(page)
  await expect(page.locator("tr[data-entry-path]")).toHaveCount(500)
  const found = await page.evaluate(() =>
    (window as unknown as { find: (text: string) => boolean }).find("large-0499.txt"),
  )
  expect(found).toBe(true)
  const last = page.locator(`tr[data-entry-path="${home}/large-0499.txt"]`)
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport()
  await page.getByRole("checkbox", { name: "Select all", exact: true }).click()
  const checkbox = last.getByRole("checkbox", { name: "Select large-0499.txt", exact: true })
  await checkbox.focus()
  await checkbox.press("Space")
  await expect(checkbox).toHaveAttribute("aria-checked", "false")
  await expect(page.getByRole("checkbox", { name: "Select all", exact: true })).toHaveAttribute(
    "aria-checked",
    "mixed",
  )
  const name = last.getByRole("button", { name: "large-0499.txt", exact: true })
  await name.focus()
  await name.press("Shift+F10")
  await expect(page.getByRole("menuitem", { name: /Rename/ })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(name).toBeFocused()
})

test("the list header stays opaque while rows scroll under it", async ({ page }) => {
  await mockFiles(page)
  const many = Array.from({ length: 60 }, (_, i) => entry(`row-${String(i).padStart(2, "0")}.txt`))
  await page.route("**/api/v1/files/list**", (route) =>
    json(route, { path: home, parent: "/home", entries: many, roots: ["/"] }),
  )
  await openFiles(page)
  const head = page.locator("[data-file-listing] thead")
  await page.locator("[data-file-listing] [data-slot='table-container']").evaluate((el) => {
    el.scrollTop = 400
  })
  // A transparent header let the scrolled rows read through the column names.
  const ground = await head.evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(ground).not.toBe("rgba(0, 0, 0, 0)")
  expect(ground).not.toBe("transparent")
  if (process.env.SHOT) {
    await page.emulateMedia({ colorScheme: "dark" })
    await page.locator("[data-file-listing]").screenshot({ path: process.env.SHOT })
  }
})

test("the sidebar is a fixed list of places that stays put while browsing", async ({ page }) => {
  await mockFiles(page)
  await openFiles(page)

  // The places, the starred folder and the system directories are all on the page.
  const sidebar = page.getByRole("navigation", { name: "Places" })
  const homeRow = sidebar.locator(`button[title='${home}']`)
  await expect(homeRow).toHaveText("operator")
  await expect(homeRow).toHaveAttribute("aria-current", "location")
  // One line a row, named for what it holds: no path or caption under it.
  await expect(sidebar.locator("button[title='/etc']")).toHaveText("Configuration")
  await expect(sidebar.locator("button[title='/']")).toHaveText("File system")
  await expect(sidebar).not.toContainText("System configuration")
  const heights = await sidebar
    .locator("li")
    .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height))
  expect(new Set(heights)).toEqual(new Set([32]))
  // A section folds under its heading and stays folded.
  await sidebar.getByRole("button", { name: "This server" }).click()
  await expect(sidebar.locator("button[title='/etc']")).toHaveCount(0)
  await page.reload()
  await expect(sidebar.getByRole("button", { name: "This server" })).toHaveAttribute(
    "aria-expanded",
    "false",
  )
  await sidebar.getByRole("button", { name: "This server" }).click()
  await expect(sidebar.locator(`button[title='${home}/photos']`)).toBeVisible()
  await expect(sidebar.locator("button[title='/var/log']")).toBeVisible()
  await expect(sidebar.locator("button[title='/etc']")).toBeVisible()
  // Home's folders are the listing's business, not the sidebar's.
  await expect(sidebar.locator(`button[title='${home}/site']`)).toHaveCount(0)

  // Walking into a folder changes the listing and marks the row, not the list.
  await sidebar.locator("button[title='/etc']").click()
  await expect(page.getByRole("button", { name: "Folders in /etc" })).toBeVisible()
  await expect(sidebar.locator("button[title='/etc']")).toHaveAttribute("aria-current", "location")
  await expect(homeRow).not.toHaveAttribute("aria-current", "location")
  await expect(sidebar.locator(`button[title='${home}/photos']`)).toBeVisible()
  await expect(sidebar.locator("button[title='/var/log']")).toBeVisible()
})

test("the commands sit in the workbench's strip, not in a page header", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockFiles(page)
  await openFiles(page)

  await expect(page.locator("[data-slot='page-header']")).toHaveCount(0)
  const strip = page.locator("[data-slot='pane-header']").first()
  for (const name of [
    "Find files Ctrl P",
    "New",
    "Upload",
    "Hide the sidebar",
    "Hide the details",
  ]) {
    await expect(strip.getByRole("button", { name, exact: true })).toBeVisible()
  }
  // The strip starts where the page's frame does: nothing sits above it.
  const frame = await strip.boundingBox()
  const pageBox = await page.locator("[data-slot='page']").boundingBox()
  expect(frame!.y - pageBox!.y).toBeLessThan(20)
})

test("tiles stay compact and toolbar controls share a height", async ({ page }) => {
  await mockFiles(page)
  await openFiles(page)
  await page.getByRole("radio", { name: "Tiles", exact: true }).click()
  const tile = page.locator('[data-entry-path="' + home + '/photos"]').first()
  const box = await tile.boundingBox()
  expect(box!.width).toBeLessThanOrEqual(104)
  expect(box!.height).toBeLessThan(105)
  // Every control in the strip has a face of one height, alone or in a group.
  const strip = page.locator("[data-slot='pane-header']").first()
  const controls = [
    ...["New", "Upload", "Arrange", "Hide the sidebar"].map((name) =>
      strip.getByRole("button", { name, exact: true }),
    ),
    ...["Folder navigation", "Search"].map((name) =>
      strip.getByRole("group", { name, exact: true }),
    ),
    strip.getByRole("radiogroup", { name: "View", exact: true }),
  ]
  const heights = await Promise.all(
    controls.map(async (control) => (await control.boundingBox())!.height),
  )
  expect(new Set(heights)).toEqual(new Set([32]))
  for (const name of ["Back to previous folder", "Refresh"]) {
    await expect(
      strip
        .getByRole("group", { name: "Folder navigation" })
        .getByRole("button", { name, exact: true }),
    ).toBeVisible()
  }
  expect(
    await page
      .getByRole("navigation", { name: "Places" })
      .locator('[aria-current="location"] .rounded-full')
      .count(),
  ).toBe(0)
})

test("find responds from the current listing before a disk search and opens from the keyboard", async ({
  page,
}) => {
  await mockFiles(page)
  await page.route("**/api/v1/files/find**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500))
    await json(route, { root: home, hits: [], truncated: false, visited: 5, elapsedMs: 500 })
  })
  await openFiles(page)
  await page.getByRole("button", { name: /^Find files\b/ }).click()
  const input = page.getByRole("combobox", { name: "Find by name" })
  await input.fill("ntsmd")
  await expect(page.getByRole("option")).toContainText("notes.md")
  await input.press("Enter")
  await expect(page.getByRole("dialog", { name: "notes.md", exact: true })).toBeVisible()
  await expect(page.getByRole("dialog", { name: "Find files", exact: true })).toBeHidden()
  await expect(page.getByRole("button", { name: "Open full editor" })).toBeVisible()
})

test("content search highlights matches, opens at the line and rejects stale results", async ({
  page,
}) => {
  await mockFiles(page)
  await page.route("**/api/v1/files/search**", async (route) => {
    const query = new URL(route.request().url()).searchParams.get("q")
    if (query === "old") await new Promise((resolve) => setTimeout(resolve, 700))
    await json(route, {
      hits: [
        {
          path: home + "/notes.md",
          name: "notes.md",
          isDir: false,
          line: 2,
          snippet: query + " hello",
          ranges: [[0, query!.length]],
        },
      ],
      truncated: false,
      unreadable: 0,
      visited: 4,
      elapsedMs: 4,
    })
  })
  await openFiles(page)
  await page.getByRole("button", { name: "Search inside files", exact: true }).click()
  const input = page.getByRole("combobox", { name: "Search file contents" })
  await input.fill("old")
  await page.waitForRequest(
    (request) => request.url().includes("/files/search") && request.url().includes("q=old"),
  )
  await input.fill("new")
  await expect(page.getByRole("option")).toContainText("new hello")
  await expect(page.getByRole("option").locator("mark")).toHaveText("new")
  // Fixed wait for a non-event: the older search's answer does not land over the newer one.
  await page.waitForTimeout(750)
  await expect(page.getByRole("option")).not.toContainText("old hello")
  await input.press("Enter")
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole("dialog", { name: "notes.md", exact: true })).toContainText("Ln 2")
  await expect(page.getByRole("dialog", { name: "Find files", exact: true })).toBeHidden()
})

async function expectSearchScreen(dialog: Locator, width: number, height: number, y = 0) {
  await expect(dialog).toHaveAttribute("data-phone-screen", "search")
  await expect.poll(() => dialog.boundingBox()).toEqual({ x: 0, y, width, height })
}

test.describe("fixed search palette", () => {
  for (const viewport of [
    { name: "desktop", width: 1280, height: 960 },
    { name: "phone", width: 375, height: 812 },
    { name: "landscape", width: 640, height: 375 },
  ]) {
    for (const mode of ["names", "content"] as const) {
      test(`${mode} keeps its frame still through every result state on ${viewport.name}`, async ({
        page,
      }, testInfo) => {
        test.setTimeout(60_000)
        await page.setViewportSize(viewport)
        await mockFiles(page)
        await page.route(
          `**/api/v1/files/${mode === "names" ? "find" : "search"}**`,
          async (route) => {
            const q = new URL(route.request().url()).searchParams.get("q")!
            await new Promise((resolve) => setTimeout(resolve, 300))
            if (q === "error")
              return json(
                route,
                {
                  error: { code: "internal", message: "Disk search unavailable", retryable: true },
                },
                500,
              )
            const count = q === "many" ? 30 : q === "single" ? 1 : q === "partial" ? 24 : 0
            await json(route, {
              hits: Array.from({ length: count }, (_, i) => ({
                ...entry(`${q}-${String(i).padStart(2, "0")}.md`),
                ...(mode === "content"
                  ? { line: i + 1, snippet: `The ${q} matching line`, ranges: [[4, 4 + q.length]] }
                  : {}),
              })),
              truncated: q === "partial",
              unreadable: q === "partial" ? 37 : 0,
              elapsedMs: 300,
            })
          },
        )
        await openFiles(page)
        if (mode === "content" && viewport.width < 1024) {
          // Below `lg` the strip keeps Find; searching inside files is in More.
          await page.getByRole("button", { name: "More", exact: true }).click()
          await page.getByRole("menuitem", { name: "Search inside files", exact: true }).click()
        } else {
          await page
            .getByRole("button", {
              name: mode === "names" ? /^Find files(?: Ctrl P)?$/ : "Search inside files",
              exact: true,
            })
            .click()
        }
        const dialog = page.getByRole("dialog", { name: "Find files" })
        const input = dialog.getByRole("combobox")
        const results = dialog.getByRole("listbox", { name: "Search results" })
        await expect(input).toBeFocused()
        await dialog.evaluate(async (el) => {
          await Promise.all(el.getAnimations().map((a) => a.finished))
        })
        await dialog.evaluate((el) => {
          const samples: { bounds: number[]; entering: boolean; exiting: boolean }[] = []
          Object.assign(el, { searchSamples: samples })
          const sample = () => {
            if (!el.isConnected) return
            const rects = [
              el,
              el.querySelector("input")!,
              el.querySelector('[role="listbox"]')!,
              el.querySelector('[data-slot="pane-footer"]')!,
            ]
            const bounds = rects.flatMap((node) => {
              const { x, y, width, height } = node.getBoundingClientRect()
              return [x, y, width, height]
            })
            let entering = false
            let exiting = false
            for (const node of el.querySelectorAll("[data-search-result]")) {
              const opacity = Number(getComputedStyle(node).opacity)
              if (opacity > 0 && opacity < 1) {
                if (node.hasAttribute("inert")) exiting = true
                else entering = true
              }
            }
            samples.push({ bounds, entering, exiting })
            requestAnimationFrame(sample)
          }
          requestAnimationFrame(sample)
        })
        const border = await input.evaluate((el) => {
          const style = getComputedStyle(el)
          return { outline: style.outlineStyle, border: style.borderWidth }
        })
        expect(border).toEqual({ outline: "none", border: "0px" })
        // The 640px window has a fine pointer. Only the narrower phone fills this frame.
        if (viewport.name === "phone") {
          await expectSearchScreen(dialog, viewport.width, viewport.height)
          await expectPressBox(input)
          await expectPressBox(dialog.getByRole("button", { name: "Cancel" }))
        } else {
          const frame = (await dialog.boundingBox())!
          expect(frame.x).toBeGreaterThanOrEqual(15)
          expect(frame.y).toBeGreaterThanOrEqual(15)
          expect(frame.x + frame.width).toBeLessThanOrEqual(viewport.width - 15)
          expect(frame.y + frame.height).toBeLessThanOrEqual(viewport.height - 15)
        }
        for (const [query, count] of [
          ["many", 30],
          ["single", 1],
          ["missing", 0],
          ["partial", 24],
          ["error", 0],
        ] as const) {
          if (query === "many") await input.pressSequentially(query, { delay: 55 })
          else await input.fill(query)
          await expect(results).toHaveAttribute("aria-busy", "false")
          await expect(results.getByRole("option")).toHaveCount(count)
          if (count) {
            const first = results.getByRole("option").first()
            await expect(first.locator("..")).toHaveCSS("opacity", "1")
            await expect(input).toHaveAttribute(
              "aria-activedescendant",
              (await first.getAttribute("id"))!,
            )
            if (mode === "content") await expect(first.locator("mark")).toHaveText(query)
            if (query === "many") {
              await input.press("ArrowUp")
              await expect(results.getByRole("option").last()).toHaveAttribute(
                "aria-selected",
                "true",
              )
              await expect(results.getByRole("option").last()).toBeInViewport()
              await input.press("ArrowDown")
              await expect(first).toHaveAttribute("aria-selected", "true")
            }
          } else await expect(input).not.toHaveAttribute("aria-activedescendant")
          if (query === "missing") await expect(results).toContainText("Try fewer words")
          if (query === "partial") {
            await expect(dialog.getByRole("status")).toContainText("Partial results")
            await expect(dialog).toContainText("37 entries could not be read")
          }
          if (query === "error") await expect(results).toContainText("Disk search unavailable")
          if (query === "many" || query === "single")
            await page.screenshot({
              path: `test-results/files-search-${mode}-${viewport.name}-${query}.png`,
            })
          await expect(input).toBeFocused()
        }
        await results.getByRole("button", { name: /Try again/ }).click()
        await expect(results).toHaveAttribute("aria-busy", "false")
        await input.fill("partial")
        await expect(results.getByRole("option")).toHaveCount(24)
        if (mode === "content") {
          await dialog.getByRole("button", { name: "Match case", exact: true }).click()
          await expect(results).toHaveAttribute("aria-busy", "false")
          await dialog.getByRole("button", { name: "Regular expression", exact: true }).click()
          await expect(results).toHaveAttribute("aria-busy", "false")
        }
        await dialog.getByText("Hidden files", { exact: true }).click()
        await expect(results).toHaveAttribute("aria-busy", "false")
        await dialog.getByRole("button", { name: "Clear search" }).click()
        await expect(input).toHaveValue("")
        await expect(input).toBeFocused()
        await dialog
          .getByRole("button", { name: mode === "names" ? "Contents" : "Names", exact: true })
          .click()
        await expect(input).toBeFocused()
        const samples = await dialog.evaluate(
          (el) =>
            (
              el as unknown as {
                searchSamples: { bounds: number[]; entering: boolean; exiting: boolean }[]
              }
            ).searchSamples,
        )
        expect(samples.length).toBeGreaterThan(20)
        for (let i = 0; i < samples[0].bounds.length; i++) {
          const values = samples.map((sample) => sample.bounds[i])
          expect(
            Math.max(...values) - Math.min(...values),
            `frame coordinate ${i} moved`,
          ).toBeLessThan(0.6)
        }
        expect(
          samples.some((sample) => sample.entering),
          "results fade in",
        ).toBe(true)
        expect(
          samples.some((sample) => sample.exiting),
          "results fade out",
        ).toBe(true)
        await testInfo.attach("frame-measurements", {
          body: JSON.stringify(
            {
              viewport,
              mode,
              frames: samples.length,
              maximumMovement: Math.max(
                ...samples[0].bounds.map((_, i) => {
                  const values = samples.map((sample) => sample.bounds[i])
                  return Math.max(...values) - Math.min(...values)
                }),
              ),
              fadeIn: samples.some((sample) => sample.entering),
              fadeOut: samples.some((sample) => sample.exiting),
            },
            null,
            2,
          ),
          contentType: "application/json",
        })
        await page.keyboard.press("Escape")
        await expect(dialog).toBeHidden()
      })
    }
  }

  test("reduced motion shows results immediately and scope controls remain reachable", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await mockFiles(page)
    await openFiles(page)
    await page.getByRole("navigation", { name: "Places" }).locator("button[title='/etc']").click()
    await expect(page.getByRole("button", { name: "Folders in /etc" })).toBeVisible()
    await page.setViewportSize({ width: 375, height: 812 })
    await page.getByRole("button", { name: /^Find files\b/ }).click()
    const dialog = page.getByRole("dialog", { name: "Find files" })
    const input = dialog.getByRole("combobox")
    const frame = await dialog.boundingBox()
    // Home is the home around the folder, or the dashboard's own when /etc is
    // inside none: a choice of where to search, which stays chosen.
    const scope = dialog.getByRole("radiogroup", { name: "Search in" })
    await expect(scope).toBeInViewport()
    await expect(scope.getByRole("radio", { name: "This folder" })).toHaveAttribute(
      "aria-checked",
      "true",
    )
    const footer = dialog.locator('[data-slot="pane-footer"]')
    await expect(footer).toContainText("/etc")
    await scope.getByRole("radio", { name: "Home" }).click()
    await expect(scope.getByRole("radio", { name: "Home" })).toHaveAttribute("aria-checked", "true")
    await expect(footer).toContainText(home)
    await expect(scope.getByRole("radio", { name: "Everywhere" })).toBeInViewport()
    await input.fill("missing")
    await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false")
    const result = dialog.locator("[data-search-result]")
    await expect(result).toHaveCSS("opacity", "1")
    await expect(result).toHaveCSS("transform", "none")
    expect(await dialog.boundingBox()).toEqual(frame)
    await page.screenshot({ path: "test-results/files-search-scope-phone.png" })
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
  })
})

test("the full editor preserves the sheet draft, saves it and navigates through a collapsible tree", async ({
  page,
}) => {
  await mockFiles(page)
  let written: { content?: string } = {}
  await page.route("**/api/v1/files/write", async (route) => {
    written = route.request().postDataJSON()
    await json(route, { ok: true })
  })
  await openFiles(page)
  await page.locator('tr[data-entry-path="' + home + '/notes.md"]').dblclick()
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await page.locator(".monaco-editor").click()
  await page.keyboard.press("Control+End")
  await page.keyboard.insertText("unsaved draft")
  await expect(page.getByRole("dialog")).toContainText("Unsaved changes")
  await page.getByRole("button", { name: "Open full editor" }).click()
  await expect(page).toHaveURL(/\/files\/editor\?/)
  await expect(page.getByRole("complementary", { name: "File explorer" })).toBeVisible()
  await expect(page.locator(".monaco-editor")).toContainText("unsaved draft")
  await page.getByRole("button", { name: "Hide file tree" }).click()
  await expect(page.getByRole("complementary", { name: "File explorer" })).toHaveCount(0)
  await page.getByRole("button", { name: "Show file tree" }).click()
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect.poll(() => written.content).toContain("unsaved draft")
  await page
    .getByRole("complementary", { name: "File explorer" })
    .getByRole("button", { name: /logo.png/ })
    .click()
  await expect(page.getByRole("button", { name: "Crop", exact: true })).toBeVisible()
})

test("unsaved full-page edits are guarded when changing files or leaving", async ({ page }) => {
  await mockFiles(page)
  await page.route("**/api/v1/files/find**", (route) =>
    json(route, { hits: [entry("notes.md")], truncated: false }),
  )
  await openFiles(page)
  await page.locator('tr[data-entry-path="' + home + '/notes.md"]').dblclick()
  await page.getByRole("button", { name: "Open full editor" }).click()
  await expect(page).toHaveURL(/\/files\/editor\?/)
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await page.locator(".monaco-editor").click()
  await page.keyboard.press("Control+End")
  await page.keyboard.insertText("dirty")
  await expect(page.getByRole("region", { name: "File editor" })).toContainText("Unsaved changes")
  await page.keyboard.press("Control+p")
  const finder = page.getByRole("combobox", { name: "Find by name" })
  await finder.fill("notes")
  await expect(page.getByRole("option")).toContainText("notes.md")
  await finder.press("Enter")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(page.locator(".monaco-editor")).toContainText("dirty")
  // Leaving through the tree must protect the draft just like Back to Files.
  await page.getByRole("button", { name: "More for this folder" }).click()
  await page.getByRole("menuitem", { name: "Open in Files" }).click()
  await expect(page.getByRole("dialog", { name: "Leave without saving?" })).toBeVisible()
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(page).toHaveURL(/\/files\/editor\?/)
  await expect(page.locator(".monaco-editor")).toContainText("dirty")
  await page.getByRole("button", { name: "Back to Files", exact: true }).click()
  await expect(page.getByRole("dialog")).toContainText("Leave without saving?")
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(page.locator(".monaco-editor")).toContainText("dirty")
  await page.evaluate(() => history.back())
  await expect(page.getByRole("dialog")).toContainText("Leave without saving?")
  await expect(page).toHaveURL(/\/files\/editor\?/)
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await page.getByRole("button", { name: "Back to Files", exact: true }).click()
  await page.getByRole("button", { name: "Discard and leave", exact: true }).click()
  await expect(page).toHaveURL(/\/files\?path=/)
})

test("local name results remain usable when the disk search fails", async ({ page }) => {
  await mockFiles(page)
  await page.route("**/api/v1/files/find**", (route) =>
    json(
      route,
      { error: { code: "internal", message: "Disk search unavailable", retryable: true } },
      500,
    ),
  )
  await openFiles(page)
  await page.getByRole("button", { name: /^Find files\b/ }).click()
  const input = page.getByRole("combobox", { name: "Find by name" })
  await input.fill("ntsmd")
  await expect(page.getByText("Disk search unavailable")).toBeVisible()
  await expect(page.getByRole("option")).toContainText("notes.md")
  await input.press("Enter")
  await expect(page.getByRole("button", { name: "Open full editor" })).toBeVisible()
})

test("a deep-linked file unfolds its ancestor folders in the full editor", async ({ page }) => {
  await mockFiles(page)
  const path = home + "/site/src/app.ts"
  await page.route("**/api/v1/files/list**", (route) => {
    const dir = new URL(route.request().url()).searchParams.get("path")
    const listing =
      dir === home
        ? [entry("site", { isDir: true })]
        : dir === home + "/site"
          ? [entry("src", { path: home + "/site/src", isDir: true })]
          : [entry("app.ts", { path })]
    return json(route, { path: dir, entries: listing })
  })
  await page.goto(`/files/editor?path=${encodeURIComponent(path)}&root=${encodeURIComponent(home)}`)
  await expect(
    page
      .getByRole("complementary", { name: "File explorer" })
      .getByRole("button", { name: /app.ts/ }),
  ).toBeVisible()
})

test("leaving the Details drawer restores the active file in the folder", async ({ page }) => {
  await mockFiles(page)
  await openFiles(page)
  const row = page.locator(`tr[data-entry-path="${home}/notes.md"]`)
  await row.click()
  await page.getByRole("button", { name: "Show the details" }).click()
  const drawer = page.getByRole("dialog", { name: "Details" })
  await expect(drawer).toContainText("notes.md")
  await page.keyboard.press("Escape")
  await expect(drawer).toBeHidden()
  await expect(row).toBeFocused()
  await expect(row).toBeInViewport()
})

test("image edits have crop handles, redo and a full editor that keeps the edit", async ({
  page,
}) => {
  await mockFiles(page)
  await mockPicture(page)
  await openFiles(page)
  await page.locator('tr[data-entry-path="' + home + '/logo.png"]').click()
  await page.getByRole("button", { name: "Show the details" }).click()
  await page
    .getByRole("dialog", { name: "Details" })
    .getByRole("button", { name: "Crop, rotate, resize" })
    .click()
  await page.getByRole("button", { name: "Right", exact: true }).click()
  await expect(page.getByLabel("Image editing canvas")).toHaveAttribute("width", "40")
  await page.getByRole("button", { name: "Undo", exact: true }).click()
  await expect(page.getByLabel("Image editing canvas")).toHaveAttribute("width", "80")
  await page.getByRole("button", { name: "Redo", exact: true }).click()
  await page.getByRole("button", { name: "Open full editor" }).click()
  await expect(page).toHaveURL(/\/files\/editor\?/)
  await expect(page.getByLabel("Image editing canvas")).toHaveAttribute("width", "40")
  const original = page.getByRole("button", { name: "Original", exact: true })
  await original.click()
  await expect(original).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByLabel("Image editing canvas")).toHaveAttribute("width", "80")
  await expect(page.getByText("80 × 40", { exact: true })).toBeVisible()
  await original.click()
  await expect(page.getByText("40 × 80", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Crop", exact: true }).click()
  await expect(page.locator(".ReactCrop__drag-handle").first()).toBeVisible()
  await expect(page.getByRole("combobox", { name: "Crop aspect ratio" })).toBeVisible()
  await page.getByRole("button", { name: /^Apply \d/ }).click()
  await expect(page.getByLabel("Image editing canvas")).toHaveAttribute("width", "32")
})

test("full editors and the search palette fit desktop and phone widths", async ({ page }) => {
  await mockFiles(page)
  await mockPicture(page, 320, 180)
  await openFiles(page)
  for (const width of [1280, 1720]) {
    await page.setViewportSize({ width, height: 960 })
    await page.getByRole("radio", { name: "Tiles", exact: true }).click()
    await page.screenshot({ path: `test-results/files-tiles-${width}.png` })
  }
  await page.getByRole("button", { name: /^Find files\b/ }).click()
  await page.getByRole("combobox", { name: "Find by name" }).fill("ntsmd")
  await expect(page.getByRole("option")).toContainText("notes.md")
  const resultBounds = await page.getByRole("listbox", { name: "Search results" }).boundingBox()
  expect(resultBounds!.height).toBeGreaterThan(300)
  await page.screenshot({ path: "test-results/files-find-1720.png" })
  await page.keyboard.press("Enter")
  await page.getByRole("button", { name: "Open full editor" }).click()
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  for (const width of [1280, 1720]) {
    await page.setViewportSize({ width, height: 960 })
    await page.screenshot({ path: `test-results/files-editor-${width}.png` })
  }
  await page.setViewportSize({ width: 375, height: 812 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  await page.screenshot({ path: "test-results/files-editor-phone.png" })
  await expect(page.getByRole("complementary", { name: "File explorer" })).toBeHidden()
  await page
    .getByRole("navigation", { name: "File editor" })
    .getByRole("button", { name: "Files" })
    .click()
  const tree = page.getByRole("complementary", { name: "File explorer" })
  await expect(tree).toBeVisible()
  await tree.getByRole("button", { name: /logo.png/ }).click()
  await expect(tree).toBeHidden()
  await expect(page.getByRole("button", { name: "Crop", exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  await page.screenshot({ path: "test-results/files-image-editor-phone.png" })
  await page.setViewportSize({ width: 640, height: 375 })
  await expect(
    page.getByRole("button", { name: "Save over original", exact: true }),
  ).toBeInViewport()
  await page.getByRole("slider", { name: "saturate", exact: true }).scrollIntoViewIfNeeded()
  await expect(page.getByRole("slider", { name: "saturate", exact: true })).toBeInViewport()
  await page.setViewportSize({ width: 1720, height: 960 })
  await page.screenshot({ path: "test-results/files-image-editor-1720.png" })
})

test("image adjustments preserve transparency without canvas filters", async ({ page }) => {
  await mockFiles(page)
  // The last pixel sits in a second strip. Exercise that path even in an
  // engine which can usually delegate the whole operation to canvas.
  await mockPicture(page, 1024, 1025, "#ff000080")
  await page.addInitScript(() => {
    Reflect.deleteProperty(CanvasRenderingContext2D.prototype, "filter")
  })
  await page.goto(editorAddress("logo.png"))
  const preview = page.getByLabel("Image editing canvas")
  const lastPixel = () =>
    preview.evaluate((canvas: HTMLCanvasElement) =>
      Array.from(canvas.getContext("2d")!.getImageData(1023, 1024, 1, 1).data),
    )
  await expect.poll(lastPixel).toEqual([255, 0, 0, 128])
  const saturation = page.getByRole("slider", { name: "saturate", exact: true })
  await saturation.press("Home")
  await expect
    .poll(async () => {
      const [r, g, b, a] = await lastPixel()
      return r === g && g === b && Math.abs(r - 54) <= 1 && a === 128
    })
    .toBe(true)
  const adjusted = await lastPixel()
  await page.getByRole("button", { name: "Apply", exact: true }).click()
  await expect(saturation).toHaveAttribute("aria-valuenow", "100")
  await expect.poll(lastPixel).toEqual(adjusted)
  await page.getByRole("button", { name: "Undo", exact: true }).click()
  await expect.poll(lastPixel).toEqual([255, 0, 0, 128])
})

test("image export saves live adjustments and a copy keeps the source dirty", async ({
  page,
  browserName,
}) => {
  await mockFiles(page)
  await mockPicture(page)
  // WebKit exposes the multipart headers but omits file bytes from postDataBuffer.
  // Read the actual file passed to fetch without changing the request.
  await page.addInitScript(() => {
    const fetch = window.fetch
    window.fetch = (...args) => {
      const body = args[1]?.body
      if (body instanceof FormData && String(args[0]).includes("/files/upload")) {
        Reflect.set(window, "imageUpload", body.get("file"))
      }
      return fetch(...args)
    }
  })
  let upload: { url: string; body: Buffer } | undefined
  await page.route("**/api/v1/files/upload**", async (route) => {
    upload = { url: route.request().url(), body: route.request().postDataBuffer()! }
    await json(route, { revisions: { "copy.png": "1".repeat(64), "logo.png": "2".repeat(64) } })
  })
  await page.goto(
    `/files/editor?path=${encodeURIComponent(home + "/logo.png")}&root=${encodeURIComponent(home)}`,
  )
  const preview = page.getByLabel("Image editing canvas")
  await expect(preview).toBeVisible()
  const previewRed = () =>
    preview.evaluate(
      (canvas: HTMLCanvasElement) => canvas.getContext("2d")!.getImageData(0, 0, 1, 1).data[0],
    )
  await expect.poll(previewRed).toBe(255)
  const brightness = page.getByRole("slider", { name: "brightness", exact: true })
  await brightness.focus()
  await brightness.press("ArrowLeft")
  await expect(page.getByText("Unsaved edits", { exact: true })).toBeVisible()
  await expect.poll(previewRed).toBeLessThan(255)
  await page.getByRole("textbox", { name: "Save image as" }).fill("copy.png")
  await page.getByRole("button", { name: "Save as", exact: true }).click()
  await expect.poll(() => upload?.url).toContain("overwrite=false")
  expect(upload!.body.toString("latin1")).toContain('filename="copy.png"')
  const exported = await page.evaluate(async () => {
    const file = Reflect.get(window, "imageUpload") as File
    const bitmap = await createImageBitmap(file)
    const canvas = document.createElement("canvas")
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const ctx = canvas.getContext("2d")!
    ctx.drawImage(bitmap, 0, 0)
    const red = ctx.getImageData(0, 0, 1, 1).data[0]
    bitmap.close()
    return {
      name: file.name,
      type: file.type,
      bytes: Array.from(new Uint8Array(await file.arrayBuffer())),
      red,
    }
  })
  expect(exported.name).toBe("copy.png")
  expect(exported.type).toBe("image/png")
  const png = Buffer.from(exported.bytes)
  const magic = Buffer.from("89504e470d0a1a0a", "hex")
  expect(png.subarray(0, magic.length)).toEqual(magic)
  if (browserName === "chromium") {
    const start = upload!.body.indexOf(magic)
    expect(start).toBeGreaterThan(0)
    expect(upload!.body.subarray(start, start + png.length)).toEqual(png)
  }
  expect(exported.red).toBeGreaterThan(0)
  expect(exported.red).toBeLessThan(255)
  expect(exported.red).toBe(await previewRed())
  await expect(page.getByText("Unsaved edits", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Back to Files", exact: true }).click()
  await expect(page.getByRole("dialog")).toContainText("Leave without saving?")
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await page.getByRole("button", { name: "Save over original", exact: true }).click()
  await expect.poll(() => upload?.url).toContain("overwrite=true")
  await expect(page.getByText("Unsaved edits", { exact: true })).toBeHidden()
  await page.getByRole("button", { name: "Right", exact: true }).click()
  await expect(page.getByText("Unsaved edits", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Save over original", exact: true }).click()
  await expect
    .poll(() => upload && new URL(upload.url).searchParams.get("expectedRevision"))
    .toBe("2".repeat(64))
  await expect(page.getByText("Unsaved edits", { exact: true })).toBeHidden()
})

test("a folder's colour is drawn everywhere it is and saved on the server", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const colours: Record<string, string> = { [`${home}/photos`]: "red" }
  await mockFiles(page, colours)
  const sent: { path: string; colour: string }[] = []
  page.on("request", (request) => {
    if (request.url().includes("/api/v1/files/colours")) sent.push(request.postDataJSON())
  })
  await openFiles(page)

  // The label the server keeps is the one drawn, in the listing and the sidebar.
  const photos = `${home}/photos`
  const row = page.locator(`tr[data-entry-path='${photos}'] [data-folder]`)
  await expect(row).toHaveAttribute("style", /--folder-red/)
  await expect(
    page
      .getByRole("navigation", { name: "Places" })
      .locator(`button[title='${photos}'] [data-folder]`),
  ).toHaveAttribute("style", /--folder-red/)

  // Picked in the inspector, it is drawn at once and sent for that folder.
  await page.locator(`tr[data-entry-path='${home}/site']`).click()
  await page.getByRole("radio", { name: "Green" }).click()
  await expect(page.locator(`tr[data-entry-path='${home}/site'] [data-folder]`)).toHaveAttribute(
    "style",
    /--folder-green/,
  )
  await expect.poll(() => sent).toEqual([{ path: `${home}/site`, colour: "green" }])

  // Choosing a folder's own default clears its label rather than storing it.
  await page.getByRole("radio", { name: "Blue" }).click()
  await expect.poll(() => sent.at(-1)).toEqual({ path: `${home}/site`, colour: "" })
  await expect(page.locator(`tr[data-entry-path='${home}/site'] [data-folder]`)).toHaveAttribute(
    "style",
    /--folder-blue/,
  )
  expect(colours).toEqual({ [`${home}/photos`]: "red" })
})

test("the compact toolbar control colours all folders and individual colours still work", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const colours: Record<string, string> = { [`${home}/photos`]: "red" }
  const palette: { defaultColour?: string } = {}
  await mockFiles(page, colours, palette)
  const sent: { url: string; body: { path?: string; colour: string } }[] = []
  page.on("request", (request) => {
    if (request.url().includes("/api/v1/files/colours")) {
      sent.push({ url: request.url(), body: request.postDataJSON() })
    }
  })
  await openFiles(page)

  const button = page.getByRole("button", { name: "Colour all folders" })
  const icon = button.locator("[data-folder]")
  const buttonBox = await button.boundingBox()
  const iconBox = await icon.boundingBox()
  expect(iconBox!.width).toBeLessThanOrEqual(18)
  expect(buttonBox!.width).toBeLessThanOrEqual(32)

  await button.click()
  await page.getByRole("menuitem", { name: "Yellow" }).click()
  await expect(page.locator(`tr[data-entry-path='${home}/photos'] [data-folder]`)).toHaveAttribute(
    "style",
    /--folder-yellow/,
  )
  await expect(page.locator(`tr[data-entry-path='${home}/site'] [data-folder]`)).toHaveAttribute(
    "style",
    /--folder-yellow/,
  )
  await expect.poll(() => sent[0]?.body).toEqual({ colour: "yellow" })
  expect(sent[0].url).toContain("/files/colours/default")
  await expect.poll(() => palette.defaultColour).toBe("yellow")
  expect(colours).toEqual({})

  await page.locator(`tr[data-entry-path='${home}/site']`).click()
  await page.getByRole("radio", { name: "Green" }).click()
  await expect(page.locator(`tr[data-entry-path='${home}/site'] [data-folder]`)).toHaveAttribute(
    "style",
    /--folder-green/,
  )
  await expect(page.locator(`tr[data-entry-path='${home}/photos'] [data-folder]`)).toHaveAttribute(
    "style",
    /--folder-yellow/,
  )
  await expect.poll(() => sent[1]?.body).toEqual({ path: `${home}/site`, colour: "green" })

  await page.reload()
  await expect(page.locator(`tr[data-entry-path='${home}/site'] [data-folder]`)).toHaveAttribute(
    "style",
    /--folder-green/,
  )
  await expect(page.locator(`tr[data-entry-path='${home}/photos'] [data-folder]`)).toHaveAttribute(
    "style",
    /--folder-yellow/,
  )
})

test("pictures are visible in the listing and Space opens the viewer", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockFiles(page)
  await openFiles(page)

  const row = page.locator(`tr[data-entry-path='${home}/logo.png']`)
  const thumb = row.locator("img")
  await expect(thumb).toHaveAttribute("src", /\/files\/raw\?/)
  await expect(thumb).toHaveJSProperty("complete", true)
  // A video row mounts its poster once it is on screen.
  await expect(page.locator(`tr[data-entry-path='${home}/clip.mp4'] video`)).toHaveCount(1)

  // One click looks: the inspector says what it is.
  await row.click()
  await expect(page.getByRole("heading", { name: "logo.png" })).toBeVisible()

  // Space is the quick look.
  await page.keyboard.press(" ")
  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  // Folders first, then files by name: clip.mp4, logo.png, notes.md.
  await expect(dialog).toContainText("logo.png")
  await expect(dialog).toContainText("2 of 3")
  await page.keyboard.press("ArrowLeft")
  await expect(dialog).toContainText("clip.mp4")
  await expect(dialog).toContainText("1 of 3")
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
})

for (const width of [1440, 390]) {
  test(`Permissions hands the keyboard back to its file at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockFiles(page)
    await openFiles(page)
    const row = page.locator(`[data-file-listing] [data-entry-path="${home}/notes.md"]`)
    await row.click({ button: "right" })
    await page.getByRole("menuitem", { name: /Permissions/ }).click()
    const dialog = page.getByRole("dialog", { name: "notes.md" })
    await dialog.getByRole("button", { name: "Cancel" }).click()
    await expect(row).toBeFocused()
    await expect(row).toBeInViewport()
  })
}

test("a right-click offers the row's verbs, or the folder's between rows", async ({ page }) => {
  await mockFiles(page)
  await openFiles(page)

  await page.locator(`tr[data-entry-path='${home}/notes.md']`).click({ button: "right" })
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitem", { name: /Open in editor/ })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: /Rename/ })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: /^Delete(?! permanently)/ })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: /^Delete permanently/ })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(menu).toBeHidden()

  await page.getByRole("columnheader", { name: /Size/ }).click({ button: "right" })
  await expect(page.getByRole("menuitem", { name: /New folder/ })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /Select all/ })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /Upload files/ })).toBeVisible()
  await page.keyboard.press("Escape")
})

test("an upload whose name is taken asks first, and keep-both sends a numbered name", async ({
  page,
}) => {
  await mockFiles(page)
  const sent: { url: string; body: string }[] = []
  await page.route("**/api/v1/files/upload**", async (route) => {
    sent.push({
      url: route.request().url(),
      body: route.request().postDataBuffer()?.toString("latin1") ?? "",
    })
    await json(route, { uploaded: ["notes (2).md"], path: home }, 201)
  })
  await openFiles(page)

  await page
    .locator("input[type='file']")
    .first()
    .setInputFiles({ name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("hi") })

  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("already exists here")
  await expect(dialog).toContainText("notes.md")
  // Nothing has been sent while the question is open.
  expect(sent).toHaveLength(0)
  await dialog.getByRole("button", { name: "Keep both" }).click()

  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0].url).toContain("overwrite=false")
  expect(sent[0].body).toContain('filename="notes (2).md"')
  await expect(page.getByText("Done")).toBeVisible()
})

test("every icon-only control on /files has an accessible name", async ({ page }) => {
  await mockFiles(page)
  await openFiles(page)

  const unnamed = await page.evaluate(() => {
    const bad: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>("button, [role='button']")) {
      if (el.offsetParent === null && el.getAttribute("aria-hidden") !== "true") continue
      const text = (el.textContent ?? "").trim()
      if (text.length > 0) continue
      const named =
        el.getAttribute("aria-label") ||
        el.getAttribute("aria-labelledby") ||
        el.querySelector(".sr-only")
      if (!named) bad.push(el.outerHTML.slice(0, 160))
    }
    return bad
  })
  expect(unnamed).toEqual([])
})

test.describe("with no hover available", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("Name and Size sort without taking the edge of Select all", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await mockFiles(page)
    await openFiles(page)
    const all = page.getByRole("checkbox", { name: "Select all", exact: true })
    const name = page.getByRole("columnheader", { name: "Name" })
    const size = page.getByRole("columnheader", { name: "Size" })
    await expectPressBox(all)
    await expectPressBox(name.getByRole("button"))
    await expectPressBox(size.getByRole("button"))
    await size.getByRole("button").tap()
    await expect(size).toHaveAttribute("aria-sort", "ascending")
    await expectPressBox(name.getByRole("button"))
    await expectPressBox(size.getByRole("button"))
    await expect(all).not.toBeChecked()
  })

  test("row actions on /files are visible without a pointer", async ({ page }) => {
    await mockFiles(page)
    await openFiles(page)
    await expect(page.locator(`tr[data-entry-path='${home}/notes.md']`)).toBeVisible()

    const hidden = await page.evaluate(() => {
      const bad: string[] = []
      for (const el of document.querySelectorAll<HTMLElement>(
        "[data-slot='table-row'] button, [data-slot='table-row'] a",
      )) {
        if (parseFloat(getComputedStyle(el).opacity) < 0.1) {
          bad.push(el.getAttribute("aria-label") ?? el.outerHTML.slice(0, 120))
        }
      }
      return bad
    })
    expect(hidden).toEqual([])
  })
})

for (const view of ["list", "grid"] as const) {
  test(`${view}: selection toggles from the whole entry without shifting the listing`, async ({
    page,
  }) => {
    await mockFiles(page)
    await openFiles(page)
    if (view === "grid") await page.getByRole("radio", { name: "Tiles", exact: true }).click()
    const photos = page.locator(`[data-file-listing] [data-entry-path="${home}/photos"]`)
    const site = page.locator(`[data-file-listing] [data-entry-path="${home}/site"]`)
    // Selection geometry is measured after the listing's entrance has settled.
    await photos.evaluate(async (el) => {
      await Promise.all(
        el
          .closest(".animate-rise")
          ?.getAnimations()
          .map((a) => a.finished) ?? [],
      )
    })
    const before = await photos.boundingBox()
    await photos.getByRole("checkbox").click()
    await expect(page.getByRole("toolbar", { name: "Selection actions" })).toBeVisible()
    expect(await photos.boundingBox()).toEqual(before)
    await site.getByRole("button", { name: "site", exact: true }).click()
    await expect(site).toHaveAttribute("data-state", "selected")
    await expect(photos).toHaveAttribute("data-state", "selected")
    await expect(page.getByRole("toolbar")).toContainText("2 items selected")
    await site.click()
    await expect(site).not.toHaveAttribute("data-state", "selected")
    await page.getByRole("toolbar").getByRole("button", { name: "Copy", exact: true }).click()
    await page.getByRole("button", { name: "Clear the selection" }).click()
    await expect(page.getByRole("button", { name: "Paste here", exact: true })).toBeVisible()
    expect(await photos.boundingBox()).toEqual(before)
    await page.getByRole("button", { name: "Forget the clipboard" }).click()
    await expect(page.getByRole("button", { name: "Paste here", exact: true })).toBeHidden()
    expect(await photos.boundingBox()).toEqual(before)
    await expect(page.locator('[data-file-listing] button[aria-label*="actions"]')).toHaveCount(0)
    await photos.dblclick()
    await expect(page.getByRole("button", { name: `Folders in ${home}/photos` })).toBeVisible()
  })

  test(`${view}: modifier selection, checkbox ranges and keyboard opening remain available`, async ({
    page,
  }) => {
    await mockFiles(page)
    await openFiles(page)
    if (view === "grid") await page.getByRole("radio", { name: "Tiles", exact: true }).click()
    const listing = page.locator("[data-file-listing]")
    const photos = listing.locator(`[data-entry-path="${home}/photos"]`)
    const notes = listing.locator(`[data-entry-path="${home}/notes.md"]`)
    await photos.getByRole("checkbox").click()
    await notes.click({ modifiers: ["Shift"] })
    await expect(listing.locator('[data-state="selected"]')).toHaveCount(5)
    await notes.click({ modifiers: ["Control"] })
    await expect(listing.locator('[data-state="selected"]')).toHaveCount(4)
    await page.keyboard.press("Escape")
    await expect(listing.locator('[data-state="selected"]')).toHaveCount(0)
    await photos.click({ modifiers: ["Meta"] })
    await expect(photos).toHaveAttribute("data-state", "selected")
    const name = photos.getByRole("button", { name: "photos", exact: true })
    await name.focus()
    await name.press("Shift+F10")
    await expect(page.getByRole("menuitem", { name: /^Rename/ })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(name).toBeFocused()
    await name.press("Enter")
    await expect(page.getByRole("button", { name: `Folders in ${home}/photos` })).toBeVisible()
  })

  test(`${view}: a marquee selects, shrinks, adds and cancels without opening entries`, async ({
    page,
  }) => {
    await mockFiles(page)
    await openFiles(page)
    if (view === "grid") await page.getByRole("radio", { name: "Tiles", exact: true }).click()
    const listing = page.locator("[data-file-listing]")
    const photos = listing.locator(`[data-entry-path="${home}/photos"]`)
    const site = listing.locator(`[data-entry-path="${home}/site"]`)
    const first = (await photos.boundingBox())!
    const second = (await site.boundingBox())!
    const viewport = (await listing.boundingBox())!
    const lastBottom = await listing
      .locator("[data-entry-path]")
      .evaluateAll((nodes) => Math.max(...nodes.map((node) => node.getBoundingClientRect().bottom)))
    const bottom = lastBottom + 8
    const start = { x: view === "grid" ? second.x + second.width + 3 : first.x + 6, y: bottom }
    const end = { x: first.x + 4, y: first.y + 4 }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y, { steps: 8 })
    await expect(page.locator("[data-file-marquee]")).toBeVisible()
    await expect(photos).toHaveAttribute("data-state", "selected")
    await expect(site).toHaveAttribute("data-state", "selected")
    if (view === "grid") {
      // Retracting past the first tile removes it from this gesture's result.
      await page.mouse.move(second.x + second.width - 2, second.y + 4, { steps: 4 })
      await expect(photos).not.toHaveAttribute("data-state", "selected")
      await expect(site).toHaveAttribute("data-state", "selected")
    }
    await page.mouse.up()
    await expect(page.locator("[data-file-marquee]")).toHaveCount(0)
    await page.keyboard.press("Escape")
    await site.getByRole("checkbox").click()
    await page.keyboard.down("Control")
    await page.mouse.move(first.x + 3, bottom)
    await page.mouse.down()
    await page.mouse.move(first.x + first.width / 2, first.y + 4, { steps: 6 })
    await expect(photos).toHaveAttribute("data-state", "selected")
    await expect(site).toHaveAttribute("data-state", "selected")
    await page.keyboard.press("Escape")
    await expect(page.locator("[data-file-marquee]")).toHaveCount(0)
    await expect(photos).not.toHaveAttribute("data-state", "selected")
    await expect(site).toHaveAttribute("data-state", "selected")
    await page.mouse.up()
    await page.keyboard.up("Control")
    // A plain click on empty space clears, while a right-click leaves selection intact.
    await page.mouse.click(viewport.x + viewport.width - 5, viewport.y + viewport.height / 2, {
      button: "right",
    })
    await page.keyboard.press("Escape")
    await expect(site).toHaveAttribute("data-state", "selected")
    await page.mouse.click(start.x, start.y)
    await expect(listing.locator('[data-state="selected"]')).toHaveCount(0)
  })

  test(`${view}: native dragging moves the selected group and Alt copies`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockFiles(page)
    const transfers: { mode: string; from: string; to: string; overwrite: boolean }[] = []
    for (const mode of ["move", "copy"]) {
      await page.route(`**/api/v1/files/${mode}`, (route) => {
        transfers.push({ mode, ...route.request().postDataJSON() })
        return json(route, { ok: true })
      })
    }
    await openFiles(page)
    if (view === "grid") await page.getByRole("radio", { name: "Tiles", exact: true }).click()
    const listing = page.locator("[data-file-listing]")
    const notes = listing.locator(`[data-entry-path="${home}/notes.md"]`)
    const logo = listing.locator(`[data-entry-path="${home}/logo.png"]`)
    const photos = listing.locator(`[data-entry-path="${home}/photos"]`)
    await notes.getByRole("checkbox").click()
    const companion = view === "list" ? "site" : "logo.png"
    await listing.locator(`[data-entry-path="${home}/${companion}"]`).click()
    await page.evaluate(() => {
      window.addEventListener("dragstart", () => {
        document.documentElement.dataset.fileDragPreview =
          document.body.lastElementChild?.textContent ?? ""
      })
    })
    await photos.evaluate((element) => {
      element.addEventListener("dragover", () => {
        element.setAttribute(
          "data-drag-sources",
          JSON.stringify(
            Array.from(document.querySelectorAll<HTMLElement>('[data-dragging="true"]')).map(
              (source) => source.dataset.entryPath,
            ),
          ),
        )
        element.setAttribute(
          "data-drop-highlight",
          String(element.classList.contains("bg-wash-brand")),
        )
      })
    })
    await notes.dragTo(photos)
    await expect.poll(() => transfers.length).toBe(2)
    expect(await page.locator("html").getAttribute("data-file-drag-preview")).toContain("2 items")
    expect(JSON.parse((await photos.getAttribute("data-drag-sources"))!)).toEqual([
      `${home}/${companion}`,
      `${home}/notes.md`,
    ])
    await expect(photos).toHaveAttribute("data-drop-highlight", "true")
    expect(transfers).toEqual([
      { mode: "move", from: `${home}/notes.md`, to: `${home}/photos/notes.md`, overwrite: false },
      {
        mode: "move",
        from: `${home}/${companion}`,
        to: `${home}/photos/${companion}`,
        overwrite: false,
      },
    ])
    await expect(listing.locator('[data-dragging="true"]')).toHaveCount(0)
    await expect(listing.locator('[data-state="selected"]')).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "operator", exact: true })).toBeVisible()
    await page.keyboard.down("Alt")
    await logo.dragTo(photos)
    await page.keyboard.up("Alt")
    await expect.poll(() => transfers.length).toBe(3)
    expect(transfers[2]).toEqual({
      mode: "copy",
      from: `${home}/logo.png`,
      to: `${home}/photos/logo.png`,
      overwrite: false,
    })
    await expect(page.getByRole("heading", { name: "logo.png", exact: true })).toBeVisible()
    // A selected folder cannot move into itself, including a drop on its sidebar alias.
    await photos.getByRole("checkbox").click()
    await photos.dragTo(
      page.getByRole("navigation", { name: "Places" }).locator(`button[title="${home}/photos"]`),
    )
    expect(transfers).toHaveLength(3)
    await expect(listing.locator('[data-dragging="true"]')).toHaveCount(0)
  })
}

test("marquee autoscroll reaches off-screen entries and stops on release", async ({ page }) => {
  await mockFiles(page)
  const many = Array.from({ length: 100 }, (_, i) =>
    entry(`item-${String(i).padStart(3, "0")}.txt`),
  )
  await page.route("**/api/v1/files/list**", (route) =>
    json(route, { path: home, parent: "/home", entries: many, roots: ["/"] }),
  )
  await openFiles(page)
  await page.getByRole("radio", { name: "Tiles", exact: true }).click()
  const listing = page.locator("[data-file-listing]")
  const scroll = listing.locator("[data-file-scroll]")
  const first = (await listing.locator("[data-entry-path]").first().boundingBox())!
  const viewport = (await scroll.boundingBox())!
  await page.mouse.move(first.x - 3, first.y + 3)
  await page.mouse.down()
  await page.mouse.move(viewport.x + viewport.width - 4, viewport.y + viewport.height - 2, {
    steps: 8,
  })
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(150)
  await page.mouse.up()
  await expect(page.locator("[data-file-marquee]")).toHaveCount(0)
  const stopped = await scroll.evaluate((el) => el.scrollTop)
  // Fixed wait for a non-event: the listing stops scrolling with the pointer.
  await page.waitForTimeout(150)
  expect(await scroll.evaluate((el) => el.scrollTop)).toBe(stopped)
  await expect(listing.locator('[data-state="selected"]')).not.toHaveCount(0)
})

test("desktop file drops still upload into the accepting folder", async ({ page }) => {
  await mockFiles(page)
  let uploadedTo = ""
  await page.route("**/api/v1/files/upload**", (route) => {
    uploadedTo = new URL(route.request().url()).searchParams.get("path") ?? ""
    return json(route, { uploaded: ["desktop.txt"] }, 201)
  })
  await openFiles(page)
  const photos = page.locator(`[data-file-listing] [data-entry-path="${home}/photos"]`)
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.items.add(new File(["from desktop"], "desktop.txt", { type: "text/plain" }))
    return data
  })
  await photos.dispatchEvent("dragenter", { dataTransfer: transfer })
  await expect(photos).toHaveClass(/bg-wash-brand/)
  await photos.dispatchEvent("drop", { dataTransfer: transfer })
  await expect.poll(() => uploadedTo).toBe(`${home}/photos`)
  await expect(photos).not.toHaveClass(/bg-wash-brand/)
})

/** A Ctrl+V the listing owns, carrying what the desktop put on the clipboard. */
async function pasteFromDesktop(
  page: Page,
  clipboard: { files?: { name: string; type: string; bytes: number[] }[]; text?: string },
) {
  await page.getByRole("region", { name: "Folder contents" }).focus()
  await page.evaluate(({ files, text }) => {
    const data = new DataTransfer()
    for (const file of files ?? [])
      data.items.add(new File([new Uint8Array(file.bytes)], file.name, { type: file.type }))
    if (text) data.setData("text/plain", text)
    const target = document.activeElement ?? document.body
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true, cancelable: true }),
    )
    target.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    )
  }, clipboard)
}

test("files and screenshots copied on the desktop paste in as uploads", async ({ page }) => {
  await mockFiles(page)
  const sent: { path: string; body: string }[] = []
  await page.route("**/api/v1/files/upload**", (route) => {
    sent.push({
      path: new URL(route.request().url()).searchParams.get("path") ?? "",
      body: route.request().postDataBuffer()?.toString("latin1") ?? "",
    })
    return json(route, { uploaded: ["x"] }, 201)
  })
  await openFiles(page)
  await pasteFromDesktop(page, {
    files: [
      { name: "report.txt", type: "text/plain", bytes: [...Buffer.from("from desktop")] },
      { name: "image.png", type: "image/png", bytes: [137, 80, 78, 71] },
    ],
  })
  await expect.poll(() => sent.length).toBe(2)
  expect(sent.every((upload) => upload.path === home)).toBe(true)
  const bodies = sent.map((upload) => upload.body).join("\n")
  expect(bodies).toContain('filename="report.txt"')
  expect(bodies).toMatch(/filename="Pasted image \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.png"/)
})

test("pasted file locations explain how to upload without copying private paths", async ({
  page,
}) => {
  await mockFiles(page)
  const uploads: string[] = []
  await page.route("**/api/v1/files/upload**", (route) => {
    uploads.push(route.request().url())
    return json(route, { uploaded: [] })
  })
  await openFiles(page)
  await pasteFromDesktop(page, { text: "file:///home/operator/personal-notes.md" })
  const warning = page.locator('[data-sonner-toast][data-type="warning"]')
  await expect(warning).toContainText("The browser sent only file paths")
  await expect(warning).toContainText("Drag the files here or use Upload.")
  await expect(warning).not.toContainText("personal-notes.md")
  expect(uploads).toEqual([])
})

test("text copied on the desktop pastes in as a text file", async ({ page }) => {
  await mockFiles(page)
  let body = ""
  await page.route("**/api/v1/files/upload**", (route) => {
    body = route.request().postDataBuffer()?.toString("latin1") ?? ""
    return json(route, { uploaded: ["x"] }, 201)
  })
  await openFiles(page)
  await pasteFromDesktop(page, { text: "hello from the desktop" })
  await expect.poll(() => body).toContain("hello from the desktop")
  expect(body).toMatch(/filename="Pasted text [^"]+\.txt"/)
})

test("Ctrl+C puts the paths on the system clipboard and Ctrl+V pastes them back", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await mockFiles(page)
  let copied: { from: string; to: string } | undefined
  await page.route("**/api/v1/files/copy", (route) => {
    copied = route.request().postDataJSON()
    return json(route, { ok: true })
  })
  await openFiles(page)
  await page.locator(`[data-file-listing] [data-entry-path="${home}/notes.md"]`).click()
  await page.keyboard.press("Control+c")
  await expect(page.getByLabel("Forget the clipboard")).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${home}/notes.md`)
  await page.locator(`[data-file-listing] [data-entry-path="${home}/photos"]`).dblclick()
  await expect.poll(() => new URL(page.url()).searchParams.get("path")).toBe(`${home}/photos`)
  await page.getByRole("region", { name: "Folder contents" }).focus()
  await page.keyboard.press("Control+v")
  await expect
    .poll(() => copied)
    .toEqual({
      from: `${home}/notes.md`,
      to: `${home}/photos/notes.md`,
      overwrite: false,
    })
})

test("pasting immediately after Enter uses the newly opened folder", async ({ page }) => {
  await mockFiles(page)
  let destination: string | undefined
  await page.route("**/api/v1/files/copy", (route) => {
    destination = route.request().postDataJSON().to
    return json(route, { ok: true })
  })
  await openFiles(page)
  await page.locator(`[data-file-listing] [data-entry-path="${home}/notes.md"]`).click()
  await page.keyboard.press("Control+c")
  await expect(page.getByLabel("Forget the clipboard")).toBeVisible()
  await page.locator(`[data-file-listing] [data-entry-path="${home}/photos"]`).click()
  // Two automation calls often leave the router time to catch up. Send the
  // next command after the synchronous render, before its slower transition.
  const path = await page
    .getByRole("region", { name: "Folder contents" })
    .evaluate(async (target) => {
      target.focus()
      const key = (key: string, ctrlKey = false) =>
        target.dispatchEvent(
          new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }),
        )
      key("Enter")
      await Promise.resolve()
      key("v", true)
      return new URLSearchParams(location.search).get("path")
    })
  expect(path).toBe(`${home}/photos`)
  await expect.poll(() => destination).toBe(`${home}/photos/notes.md`)
})

test("a failed native move keeps its source preview available", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockFiles(page)
  await page.route("**/api/v1/files/move", (route) =>
    json(route, { error: "Permission denied" }, 403),
  )
  await openFiles(page)
  const notes = page.locator(`[data-file-listing] [data-entry-path="${home}/notes.md"]`)
  const photos = page.locator(`[data-file-listing] [data-entry-path="${home}/photos"]`)
  await notes.getByRole("checkbox").click()
  await notes.dragTo(photos)
  await expect(page.getByText("Could not move notes.md", { exact: true })).toBeVisible()
  await expect(page.getByRole("heading", { name: "notes.md", exact: true })).toBeVisible()
  await expect(page.locator('[data-dragging="true"]')).toHaveCount(0)
})

test("canceling or skipping a cut conflict keeps the pending clipboard for retry", async ({
  page,
}) => {
  await mockFiles(page)
  await page.route("**/api/v1/files/list**", (route) => {
    const dir = new URL(route.request().url()).searchParams.get("path") ?? home
    return json(route, {
      path: dir,
      parent: home,
      roots: ["/"],
      entries: dir === home ? entries : [entry("notes.md", { path: `${dir}/notes.md` })],
    })
  })
  await openFiles(page)
  await page.locator(`[data-file-listing] [data-entry-path="${home}/notes.md"]`).click()
  await page.keyboard.press("Control+x")
  await page.locator(`[data-file-listing] [data-entry-path="${home}/photos"]`).dblclick()
  await page.getByRole("button", { name: "Paste here", exact: true }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click()
  await page.getByRole("button", { name: "Paste here", exact: true }).click()
  await expect(page.getByRole("dialog")).toContainText("notes.md")
  await page.getByRole("dialog").getByRole("button", { name: "Skip it", exact: true }).click()
  await expect(page.getByRole("button", { name: "Paste here", exact: true })).toBeVisible()
})

test("a stale file save preserves the draft and reviews the current server revision", async ({
  page,
}) => {
  await mockFiles(page)
  let revision = "opened"
  let content = "# Notes\nhello\n"
  const writes: Record<string, unknown>[] = []
  await page.route("**/api/v1/files/read**", (route) =>
    json(route, {
      path: `${home}/notes.md`,
      content,
      revision,
      size: content.length,
      language: "markdown",
      binary: false,
      modeOctal: "0644",
    }),
  )
  await page.route("**/api/v1/files/write", async (route) => {
    const body = route.request().postDataJSON()
    writes.push(body)
    if (body.expectedRevision !== revision)
      return json(route, { error: { code: "content_conflict", message: "Changed on disk" } }, 409)
    content = body.content
    revision = "saved"
    return json(route, { revision })
  })
  await openFiles(page)
  await page.locator(`[data-file-listing] [data-entry-path="${home}/notes.md"]`).dblclick()
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await page.locator(".monaco-editor").click()
  await page.keyboard.press("Control+End")
  await page.keyboard.insertText("MY DRAFT")
  revision = "external"
  content = "NATIVE CHANGE\n"
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByRole("alert").filter({ hasText: "Your draft is kept" })).toContainText(
    "Your draft is kept",
  )
  await expect(page.locator(".monaco-editor")).toContainText("MY DRAFT")
  expect(writes[0].expectedRevision).toBe("opened")
  await page.getByRole("button", { name: "Review current file", exact: true }).click()
  await expect(page.locator("pre").filter({ hasText: "NATIVE CHANGE" })).toBeVisible()
  await expect(page.locator("pre").filter({ hasText: "MY DRAFT" })).toBeVisible()
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect.poll(() => writes.length).toBe(2)
  expect(writes[1].expectedRevision).toBe("external")
})

test("folder uploads review nested collisions and keep both within the merged folder", async ({
  page,
}) => {
  await mockFiles(page)
  const sent: { path: string | null; body: string; overwrite: string | null }[] = []
  await page.route("**/api/v1/files/list**", (route) => {
    const dir = new URL(route.request().url()).searchParams.get("path") ?? home
    return json(route, {
      path: dir,
      parent: home,
      roots: ["/"],
      entries: dir === home ? entries : [entry("a.txt", { path: `${dir}/a.txt` })],
    })
  })
  await page.route("**/api/v1/files/upload**", (route) => {
    const url = new URL(route.request().url())
    sent.push({
      path: url.searchParams.get("path"),
      overwrite: url.searchParams.get("overwrite"),
      body: route.request().postDataBuffer()?.toString("latin1") ?? "",
    })
    return json(route, { uploaded: ["a (2).txt"] }, 201)
  })
  await openFiles(page)
  // A directory dropped by the desktop entry API retains its relative path.
  await page.locator("input[webkitdirectory]").evaluate((input: HTMLInputElement) => {
    const transfer = new DataTransfer()
    const file = new File(["new contents"], "a.txt", { type: "text/plain" })
    Object.defineProperty(file, "webkitRelativePath", { value: "photos/a.txt" })
    transfer.items.add(file)
    input.files = transfer.files
    input.dispatchEvent(new Event("change", { bubbles: true }))
  })
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("photos/a.txt")
  await expect(dialog).toContainText("folders will be merged")
  expect(sent).toHaveLength(0)
  await dialog.getByRole("button", { name: "Keep both", exact: true }).click()
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0].path).toBe(`${home}/photos`)
  expect(sent[0].overwrite).toBe("false")
  expect(sent[0].body).toContain('filename="a (2).txt"')
})

test("a partially failed cut paste retries only files that have not moved", async ({ page }) => {
  await mockFiles(page)
  const moved: string[] = []
  await page.route("**/api/v1/files/move", (route) => {
    const body = route.request().postDataJSON()
    moved.push(body.from)
    if (body.from.endsWith("logo.png"))
      return json(
        route,
        { error: { code: "permission_denied", message: "Fixture refuses this file" } },
        403,
      )
    return json(route, { ok: true })
  })
  await openFiles(page)
  const listing = page.locator("[data-file-listing]")
  await listing.locator(`[data-entry-path="${home}/notes.md"]`).getByRole("checkbox").click()
  await listing.locator(`[data-entry-path="${home}/logo.png"]`).click()
  await page
    .getByRole("toolbar", { name: "Selection actions" })
    .getByRole("button", { name: "Cut", exact: true })
    .click()
  await listing.locator(`[data-entry-path="${home}/photos"]`).dblclick()
  await page.getByRole("button", { name: "Paste here", exact: true }).click()
  await expect(page.getByText("1 item ready to move", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Paste here", exact: true }).click()
  await expect.poll(() => moved.length).toBe(3)
  expect(moved.filter((path) => path.endsWith("notes.md"))).toHaveLength(1)
  expect(moved.filter((path) => path.endsWith("logo.png"))).toHaveLength(2)
})

// The working bar belongs to dialogs. A page operation keeps its own
// feedback — the toast it ends with — and draws no bar over the workspace.
for (const action of ["copy", "move", "duplicate", "extract"]) {
  test(`progress: file ${action} draws no working bar on the page`, async ({ page }) => {
    await mockFiles(page)
    await page.setViewportSize({ width: 1280, height: 900 })
    if (action === "extract")
      await page.route("**/api/v1/files/list**", (route) =>
        json(route, {
          path: home,
          parent: "/home",
          roots: ["/"],
          entries: [...entries, entry("backup.zip", { size: 1200000 })],
        }),
      )
    const held = await heldResponse(
      page,
      `/files/${action === "duplicate" ? "copy" : action}`,
      action === "extract" ? { extracted: 3 } : { ok: true },
    )
    await openFiles(page)
    const item = (name: string) => page.locator(`[data-entry-path='${home}/${name}']`)
    if (action === "copy" || action === "move") {
      await item("notes.md").click()
      await page.keyboard.press(action === "copy" ? "ControlOrMeta+c" : "ControlOrMeta+x")
      await item("site").dblclick()
      await page.getByRole("button", { name: "Paste here", exact: true }).click()
    } else {
      await item(action === "extract" ? "backup.zip" : "notes.md").click({ button: "right" })
      await page
        .getByRole("menuitem", {
          name: action === "extract" ? /Extract/ : "Duplicate",
          exact: action !== "extract",
        })
        .click()
    }
    await expect.poll(() => held.calls()).toBe(1)
    await expect(page.locator("[data-slot=operation-progress]")).toHaveCount(0)
    await expect(page.getByRole("progressbar")).toHaveCount(0)
    held.release()
  })
}

for (const width of [1280, 390]) {
  test(`progress: file delete counts its items in the dialog's footer at ${width}px`, async ({
    page,
  }) => {
    await mockFiles(page)
    await page.setViewportSize({ width, height: 900 })
    const held = await heldResponse(page, "/files/delete", { ok: true })
    await openFiles(page)
    const item = (name: string) => page.locator(`[data-entry-path='${home}/${name}']`)
    await item("notes.md").getByRole("checkbox").click()
    await item("logo.png").getByRole("checkbox").click()
    await page.keyboard.press("Delete")
    const dialog = page.getByRole("dialog")
    await dialog.evaluate((element) =>
      Promise.all(element.getAnimations().map((animation) => animation.finished)),
    )
    const before = await dialog.boundingBox()
    const footer = dialog.getByRole("button", { name: "Cancel", exact: true }).locator("..")
    const strip = await footer.boundingBox()
    const progress = page.locator("[data-slot=operation-progress]")
    await recordProgress(
      page,
      `files-delete-${width}`,
      async () => {
        await dialog.getByRole("button", { name: "Move to Trash", exact: true }).click()
        // Part of the footer, not a box over the body: the words sit beside
        // the buttons, the track runs along the footer's top edge on the line
        // of the dialog's text, and the dialog keeps its size.
        await expect(footer.locator("[data-slot=operation-progress]")).toBeVisible()
        await expect(progress).toContainText("0 of 2 processed")
        const track = await footer.getByRole("progressbar").boundingBox()
        expect(Math.abs(track!.y - strip!.y)).toBeLessThanOrEqual(1)
        const [left, right] = [
          track!.x - strip!.x,
          strip!.x + strip!.width - (track!.x + track!.width),
        ]
        expect(Math.abs(left - right)).toBeLessThanOrEqual(1)
        expect(left).toBeGreaterThan(0)
        expect(left).toBeLessThanOrEqual(20)
        await expect.poll(() => dialog.boundingBox()).toEqual(before)
        expect(await footer.boundingBox()).toEqual(strip)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        )
      },
      progress,
      async () => {
        held.release()
        await expect(dialog).toHaveCount(0)
      },
    )
    expect(held.calls()).toBe(2)
  })
}

test("a stale image save keeps the transformed canvas and original revision through handoff", async ({
  page,
}) => {
  await mockFiles(page)
  const originalRevision = await mockPicture(page)
  let savedName = ""
  let expectedRevision = ""
  let originalSaves = 0
  await page.route("**/api/v1/files/upload**", async (route) => {
    const query = new URL(route.request().url()).searchParams
    expectedRevision = query.get("expectedRevision") ?? ""
    const body = route.request().postDataBuffer()!.toString("latin1")
    savedName = /filename="([^"]+)"/.exec(body)?.[1] ?? ""
    if (query.get("overwrite") === "true") {
      originalSaves += 1
      return json(route, { error: { code: "content_conflict", message: "Image changed" } }, 409)
    }
    return json(route, { revisions: { [savedName]: "1".repeat(64) } }, 201)
  })
  await openFiles(page)
  await page.locator(`tr[data-entry-path="${home}/logo.png"]`).click()
  await page.getByRole("button", { name: "Show the details" }).click()
  await page
    .getByRole("dialog", { name: "Details" })
    .getByRole("button", { name: "Crop, rotate, resize" })
    .click()
  await page.getByRole("button", { name: "Right", exact: true }).click()
  await expect(page.getByLabel("Image editing canvas")).toHaveAttribute("width", "40")
  // Both editors show the same canvas and Save command. Hold the navigation
  // so the departing sheet has to protect the draft even on a slow connection.
  let release = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/files/editor?**", async (route) => {
    await gate
    await route.continue()
  })
  await page.getByRole("button", { name: "Open full editor" }).click()
  try {
    await expect(page.locator("[inert]").getByLabel("Image editing canvas")).toHaveAttribute(
      "width",
      "40",
    )
    expect(originalSaves).toBe(0)
  } finally {
    release()
  }
  await expect(page).toHaveURL(editorAddress("logo.png"))
  const editor = page.getByRole("main")
  await expect(editor.getByLabel("Image editing canvas")).toHaveAttribute("width", "40")
  await editor.getByRole("button", { name: "Save over original", exact: true }).click()
  await expect(page.getByRole("alert").filter({ hasText: "Your edits are kept" })).toContainText(
    "Your edits are kept",
  )
  expect(expectedRevision).toBe(originalRevision)
  expect(expectedRevision).toMatch(/^[a-f0-9]{64}$/)
  expect(originalSaves).toBe(1)
  await expect(page.getByLabel("Image editing canvas")).toHaveAttribute("width", "40")
  await expect(page.getByText("Unsaved edits", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Save over original", exact: true })).toBeDisabled()
  await page.getByRole("textbox", { name: "Save image as" }).fill("edited-copy.png")
  await page.getByRole("button", { name: "Save as", exact: true }).click()
  await expect.poll(() => savedName).toBe("edited-copy.png")
  expect(expectedRevision).toBe("")
  await expect(page.getByText("Unsaved edits", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Reload current image", exact: true }).click()
  await expect(page.getByRole("dialog")).toContainText("Discard edits and reload the image?")
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(page.getByLabel("Image editing canvas")).toHaveAttribute("width", "40")
  await page.getByRole("button", { name: "Reload current image", exact: true }).click()
  await page.getByRole("button", { name: "Discard and reload", exact: true }).click()
  await expect(page.getByLabel("Image editing canvas")).toHaveAttribute("width", "80")
  await expect(page.getByText("Unsaved edits", { exact: true })).toBeHidden()
})

async function holdImageEncoding(page: Page) {
  await page.addInitScript(() => {
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (callback, ...options) {
      const encodeCanvas = encode.bind(this)
      Object.assign(window, {
        imageEncodingStarted: true,
        finishImageEncoding: () =>
          new Promise<void>((resolve) => {
            encodeCanvas(
              (blob) => {
                callback(blob)
                queueMicrotask(resolve)
              },
              ...options,
            )
          }),
      })
    }
  })
}

for (const exit of ["account cleanup", "editor departure"] as const) {
  test(`an image encoded after ${exit} cannot publish the departed canvas`, async ({ page }) => {
    await holdImageEncoding(page)
    await mockFiles(page)
    await mockPicture(page)
    let uploads = 0
    await page.route("**/api/v1/files/upload**", async (route) => {
      uploads += 1
      return json(route, { revisions: { "logo.png": "2".repeat(64) } }, 201)
    })
    await page.goto(`/files/editor?path=${encodeURIComponent(`${home}/logo.png`)}`)
    await page.getByRole("button", { name: "Right", exact: true }).click()
    await page.getByRole("button", { name: "Save over original", exact: true }).click()
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, "imageEncodingStarted")))
      .toBe(true)
    if (exit === "account cleanup") {
      await page.evaluate(() => window.dispatchEvent(new Event("jd-working-state-cleared")))
    } else {
      await page.getByRole("button", { name: "Back to Files", exact: true }).click()
      await page.getByRole("button", { name: "Discard and leave", exact: true }).click()
      await expect(page.getByLabel("Image editing canvas")).toHaveCount(0)
    }
    await page.evaluate(() => Reflect.get(window, "finishImageEncoding")())
    expect(uploads).toBe(0)
    await expect(page.getByText("Saved logo.png", { exact: true })).toHaveCount(0)
  })
}

test("account cleanup aborts a pending image upload and suppresses late completion", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const fetch = window.fetch
    window.fetch = (...args) => {
      if (String(args[0]).includes("/files/upload")) {
        return new Promise<Response>((resolve) => {
          const signal = args[1]?.signal
          signal?.addEventListener("abort", () =>
            Object.assign(window, { imageUploadAborted: true }),
          )
          Object.assign(window, {
            imageUploadStarted: true,
            finishImageUpload: () => {
              resolve(
                new Response(JSON.stringify({ revisions: { "logo.png": "2".repeat(64) } }), {
                  status: 201,
                  headers: { "Content-Type": "application/json" },
                }),
              )
              return new Promise<void>((settled) => setTimeout(settled, 0))
            },
          })
        })
      }
      return fetch(...args)
    }
  })
  await mockFiles(page)
  await mockPicture(page)
  await page.goto(`/files/editor?path=${encodeURIComponent(`${home}/logo.png`)}`)
  await page.getByRole("button", { name: "Right", exact: true }).click()
  await page.getByRole("button", { name: "Save over original", exact: true }).click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, "imageUploadStarted"))).toBe(true)
  await page.evaluate(() => window.dispatchEvent(new Event("jd-working-state-cleared")))
  await expect.poll(() => page.evaluate(() => Reflect.get(window, "imageUploadAborted"))).toBe(true)
  await page.evaluate(() => Reflect.get(window, "finishImageUpload")())
  await expect(page.getByText("Saved logo.png", { exact: true })).toHaveCount(0)
  await expect(page.getByText("Unsaved edits", { exact: true })).toBeVisible()
})

/**
 * The rows React drew since this was last asked, by path; `null` the first time.
 *
 * React keeps the props a host element was last drawn with on the element
 * itself, and a row that sat a render out still holds the object it held. A
 * count of renders, which a timing cannot give on a busy machine.
 */
function rowsDrawn(page: Page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>("tr[data-entry-path]")]
    const key = Object.keys(rows[0] ?? {}).find((k) => k.startsWith("__reactProps$"))
    if (!key) throw new Error("no __reactProps$ on a row: React keeps its props elsewhere now")
    const held = Reflect.get(window, "jdRowProps") as Map<string, unknown> | undefined
    const now = new Map(rows.map((row) => [row.dataset.entryPath ?? "", Reflect.get(row, key)]))
    Reflect.set(window, "jdRowProps", now)
    return held
      ? [...now].filter(([path, props]) => held.get(path) !== props).map(([p]) => p)
      : null
  })
}

test("a large folder draws the rows a click is about, and none for a reading of the disk", async ({
  page,
}) => {
  const big = "/srv/big"
  const many = Array.from({ length: 300 }, (_, i) => ({
    ...entry(`tool-${String(i).padStart(3, "0")}`, { size: 1000 + i }),
    path: `${big}/tool-${String(i).padStart(3, "0")}`,
  }))
  await mockFiles(page)
  await page.route("**/api/v1/files/list**", (route) =>
    json(route, { path: big, parent: "/srv", entries: many, roots: ["/"] }),
  )
  // The shell's metrics stream, held open so the test can send the frames.
  let stream: WebSocketRoute | undefined
  await page.routeWebSocket("**/api/v1/system/stream**", (socket) => {
    stream = socket
  })
  const frame = (free: number) =>
    JSON.stringify({
      type: "metrics",
      data: {
        ...hostSnapshot,
        ts: new Date().toISOString(),
        mounts: hostSnapshot.mounts.map((m) => (m.mountpoint === "/srv" ? { ...m, free } : m)),
      },
    })

  await page.goto(`/files?path=${encodeURIComponent(big)}`)
  const row = (n: number) => page.locator(`tr[data-entry-path='${many[n].path}']`)
  await expect(page.locator("tr[data-entry-path]")).toHaveCount(300)
  await expect.poll(() => stream !== undefined).toBe(true)
  stream!.send(frame(380 * 1024 ** 3))
  await expect(page.getByText("380.0 GB free on /srv")).toBeVisible()
  // Rows near the window load their thumbnails as they are seen; let that end.
  await expect.poll(() => rowsDrawn(page)).toEqual([])

  // A frame every two seconds is the page's life. The footer follows the
  // reading and no row is drawn for it; each frame used to draw all 300.
  stream!.send(frame(379 * 1024 ** 3))
  await expect(page.getByText("379.0 GB free on /srv")).toBeVisible()
  stream!.send(frame(378 * 1024 ** 3))
  await expect(page.getByText("378.0 GB free on /srv")).toBeVisible()
  expect(await rowsDrawn(page)).toEqual([])

  // A click makes one row the active one: that row is drawn, and on the next
  // click the one it took the place of. Not the other 298.
  await row(3).click({ position: { x: 300, y: 8 } })
  await expect(row(3)).toHaveAttribute("tabindex", "0")
  expect(await rowsDrawn(page)).toEqual([many[3].path])
  await row(7).click({ position: { x: 300, y: 8 } })
  await expect(row(7)).toHaveAttribute("tabindex", "0")
  await expect(row(3)).toHaveAttribute("tabindex", "-1")
  expect(((await rowsDrawn(page)) ?? []).sort()).toEqual([many[3].path, many[7].path])

  // The handlers a row holds are the page's for its whole life, and still act
  // on what the page knows now: a Ctrl-click adds to the selection the first
  // one started, and the row's own verb opens the row it is on.
  await row(9).click({ position: { x: 300, y: 8 }, modifiers: ["ControlOrMeta"] })
  await row(11).click({ position: { x: 300, y: 8 }, modifiers: ["ControlOrMeta"] })
  await expect(page.getByText("2 items selected").first()).toBeVisible()
  await expect(row(9)).toHaveAttribute("data-state", "selected")
  await expect(row(11)).toHaveAttribute("data-state", "selected")
})

test("a folder on a share says the share's room, under a bind of a folder in it too", async ({
  page,
}) => {
  // The box is listed once, at /mnt/storagebox, and bound into /srv as well.
  const box = { ...storageBox, alsoAt: ["/srv/films"] }
  await mockFiles(page)
  await page.route("**/api/v1/files/list**", (route) => {
    const path = new URL(route.request().url()).searchParams.get("path") ?? "/"
    return json(route, { path, parent: "/", entries: [], roots: ["/"] })
  })
  await page.routeWebSocket("**/api/v1/system/stream**", (socket) => {
    socket.send(
      JSON.stringify({
        type: "metrics",
        data: {
          ...hostSnapshot,
          ts: new Date().toISOString(),
          mounts: [...hostSnapshot.mounts, box],
        },
      }),
    )
  })

  await page.goto(`/files?path=${encodeURIComponent("/mnt/storagebox/media")}`)
  await expect(page.getByText("5.0 TB free on /mnt/storagebox")).toBeVisible()
  // /srv is a disk of its own, and the bind in it is the box: not /srv's room.
  await page.goto(`/files?path=${encodeURIComponent("/srv/films/2024")}`)
  await expect(page.getByText("5.0 TB free on /mnt/storagebox")).toBeVisible()
  await page.goto(`/files?path=${encodeURIComponent("/srv/filmsy")}`)
  await expect(page.getByText("380.0 GB free on /srv")).toBeVisible()
})

/**
 * One pane at a time below `lg` (`components/phone-panes.tsx`).
 *
 * Files wrapped its strip to three rows of glyphs on a phone and had nowhere
 * to show the places or the details at all; the editor wrapped its commands
 * to three more and kept its tree in a drawer. Each is one full-height pane
 * now, as the Git workspace is, under a strip of one row and a bar of the
 * panes. What the strip no longer draws is a word in a menu, so nothing a desk
 * can do is out of a finger's reach.
 */
const PHONE = { width: 390, height: 844 }

const boxOf = async (locator: Locator) => {
  const found = await locator.boundingBox()
  expect(found).not.toBeNull()
  return found!
}

/** Nothing scrolls but what is inside the pane: not the window, not the page, not sideways. */
async function expectHeldToTheWindow(page: Page) {
  const overflow = await page.evaluate(() => {
    const html = document.documentElement
    const held = document.querySelector("[data-slot=page]")!
    return {
      sideways: html.scrollWidth - html.clientWidth,
      down: html.scrollHeight - html.clientHeight,
      page: held.scrollHeight - held.clientHeight,
    }
  })
  expect(overflow.sideways).toBeLessThanOrEqual(0)
  expect(overflow.down).toBeLessThanOrEqual(0)
  expect(overflow.page).toBeLessThanOrEqual(1)
}

/** The bar is over the panes, edge to edge, and 56px of finger. */
async function expectBarOver(bar: Locator) {
  const at = await boxOf(bar)
  expect(Math.round(at.x)).toBe(0)
  expect(Math.round(at.width)).toBe(PHONE.width)
  expect(Math.round(at.height)).toBe(56)
  expect(at.y).toBeLessThan(PHONE.height / 4)
}

/** A pane is the whole width, and runs from under the bar down to the foot of the frame. */
async function expectFullPane(pane: Locator, bar: Locator) {
  const at = await boxOf(pane)
  const over = await boxOf(bar)
  expect(Math.round(at.x)).toBe(0)
  expect(Math.round(at.width)).toBe(PHONE.width)
  expect(Math.round(at.y)).toBeGreaterThanOrEqual(Math.round(over.y + over.height))
  expect(Math.round(at.y + at.height)).toBeLessThanOrEqual(await frameFoot(pane.page()))
  expect(at.height).toBeGreaterThan(PHONE.height / 2)
}

const editorAddress = (name: string) =>
  `/files/editor?path=${encodeURIComponent(`${home}/${name}`)}&root=${encodeURIComponent(home)}`

test.describe("Files on a phone", () => {
  test.use({ viewport: PHONE, hasTouch: true })

  const bar = (page: Page) => page.getByRole("navigation", { name: "Files", exact: true })
  const stop = (page: Page, name: string) => bar(page).getByRole("button", { name, exact: true })
  const strip = (page: Page) => page.locator("[data-slot='pane-header']").first()
  const listing = (page: Page) => page.getByRole("region", { name: "Folder contents" })
  const places = (page: Page) => page.getByRole("navigation", { name: "Places" })
  const inspector = (page: Page) => page.locator("[data-files-inspector]")
  // Exercise the same taps a phone uses to enter and pick from each list.
  const pick = async (page: Page, ...names: string[]) => {
    await page.getByRole("button", { name: "More", exact: true }).tap()
    const choices = ["View", "Sort by", "Colour all folders"].includes(names[0])
    for (const [index, name] of names.entries()) {
      const role = choices && index === 1 ? "menuitemcheckbox" : "menuitem"
      await page.getByRole(role, { name, exact: true }).tap()
    }
  }

  test("enlarged text leaves a folder name to tap beside selection and actions", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 770 })
    await page.emulateMedia({ reducedMotion: "reduce" })
    await mockFiles(page)
    await openFiles(page)
    const stripHeight = () => strip(page).evaluate((element) => element.clientHeight)
    const initial = await stripHeight()
    const larger = await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const folder = listing(page).getByRole("button", { name: "photos", exact: true })
    await expect(folder).toBeVisible()
    const current = strip(page).getByRole("button", { name: "operator", exact: true })
    await expect(current).toBeInViewport({ ratio: 0.99 })
    const more = strip(page).getByRole("button", { name: "More", exact: true })
    await expect(more).toBeInViewport({ ratio: 1 })
    await more.tap()
    await expect(page.getByRole("menuitem", { name: "Sort by" })).toBeVisible()
    await page.keyboard.press("Escape")

    // The selection toolbar must leave an entry above it to continue selecting.
    const checkbox = listing(page).getByRole("checkbox", { name: "Select photos" })
    await checkbox.tap()
    const actions = page.getByRole("toolbar", { name: "Selection actions" })
    await expect(actions).toBeVisible()
    const name = await boxOf(folder)
    expect(name.y + name.height).toBeLessThanOrEqual((await boxOf(actions)).y)
    await checkbox.tap()
    await expect(actions).toBeHidden()
    await folder.tap()
    await expect(listing(page)).toHaveAttribute("data-folder-path", home + "/photos")
    await expectHeldToTheWindow(page)
    // A resize would hide a stale container query. Restore the text in place.
    await larger.evaluate((style) => style.parentNode?.removeChild(style))
    await expect.poll(stripHeight).toBe(initial)
  })

  async function checkFolderStrip(page: Page, sizes: { width: number; height: number }[]) {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await mockFiles(page)
    await openFiles(page)
    const toolbar = strip(page)
    const current = toolbar.getByRole("button", { name: "operator", exact: true })
    const siblings = toolbar.getByRole("button", { name: `Folders in ${home}`, exact: true })
    let compact = false
    for (const viewport of sizes) {
      await page.setViewportSize(viewport)
      compact = viewport.width < 680 || viewport.height <= 430
      await expect(toolbar.getByRole("button", { name: "More", exact: true })).toHaveCount(
        compact ? 1 : 0,
      )
      if (compact) {
        await expect(stop(page, "Details")).toBeInViewport()
        await expect(listing(page)).toHaveAttribute("data-folder-path", home)
        await expectPressBox(page.getByRole("button", { name: "Files shortcuts" }))
      }
      await expect(toolbar.getByRole("group", { name: "Folder navigation" })).toHaveCSS(
        "height",
        "40px",
      )
      expect((await boxOf(toolbar)).height).toBeLessThanOrEqual(compact ? 53 : 99)
      // Probe the controls together while the toolbar is still at this size.
      const controls = [
        current,
        siblings,
        toolbar.getByRole("button", { name: /^Find files\b/ }),
        toolbar.getByRole("button", { name: "Type a path" }),
      ]
      if (!compact) {
        for (const name of [
          "Go to parent folder",
          "Refresh",
          "Search inside files",
          "Hide the sidebar",
        ]) {
          controls.push(toolbar.getByRole("button", { name, exact: true }))
        }
        controls.push(toolbar.getByRole("radio", { name: "Tiles" }))
      }
      await Promise.all(controls.map((control) => expectPressBox(control)))
      if (!compact) {
        const place = places(page).getByRole("button", { name: "Configuration", exact: true })
        await place.scrollIntoViewIfNeeded()
        await expectPressBox(place)
      }
      await expectHeldToTheWindow(page)
    }
    await siblings.tap()
    const menu = page.getByRole("menu", { name: `Folders in ${home}`, exact: true })
    const { width, height } = sizes.at(-1)!
    const leave = menu.getByRole("menuitem", { name: "Back", exact: true })
    if (compact) {
      await expectPhoneScreen(menu, "destinations", width, height)
      await expectPressBox(leave)
      await leave.tap()
      await expect(siblings).toBeFocused()
      await expect(listing(page)).toHaveAttribute("data-folder-path", home)
      await siblings.tap()
    } else {
      await expect(menu).toBeVisible()
      await expect(leave).toHaveCount(0)
      expect((await menu.boundingBox())!.width).toBeLessThan(width)
    }
    await menu.getByRole("menuitem", { name: "photos", exact: true }).tap()
    await expect(listing(page)).toHaveAttribute("data-folder-path", `${home}/photos`)
    const back = toolbar.getByRole("button", { name: "Back to previous folder" })
    await expectPressBox(back)
    await back.tap()
    await expect(listing(page)).toHaveAttribute("data-folder-path", home)
    if (compact) {
      await toolbar.getByRole("button", { name: "More", exact: true }).tap()
      await expectPhoneScreen(
        page.getByRole("menu", { name: "More", exact: true }),
        "destinations",
        width,
        height,
      )
    }
    const forward = compact
      ? page.getByRole("menuitem", { name: "Forward", exact: true })
      : toolbar.getByRole("button", { name: "Forward to next folder" })
    await expectPressBox(forward)
    await forward.tap()
    await expect(listing(page)).toHaveAttribute("data-folder-path", `${home}/photos`)
  }

  // Exercise history in the compact toolbar as well as the full one.
  const landscape = { width: 844, height: 390 }
  test("the folder strip keeps its press targets and current folder through rotation", async ({
    page,
  }) => {
    await checkFolderStrip(page, [
      { width: 360, height: 740 },
      PHONE,
      { width: 667, height: 375 },
      { width: 680, height: 360 },
      landscape,
    ])
  })

  test("the folder strip keeps its press targets and history when opening the tablet layout", async ({
    page,
  }) => {
    await checkFolderStrip(page, [
      landscape,
      { width: 932, height: 430 },
      { width: 768, height: 1024 },
      { width: 1024, height: 768 },
    ])
  })

  test("a narrow path can be typed and completed by touch", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await mockFiles(page)
    await page.route("**/api/v1/files/complete**", (route) => {
      const prefix = new URL(route.request().url()).searchParams.get("prefix")
      return json(route, prefix === `${home}/ph` ? [entry("photos", { isDir: true })] : [])
    })
    await openFiles(page)
    await strip(page).getByRole("button", { name: "Type a path" }).tap()
    const input = strip(page).getByRole("textbox", { name: "Folder path" })
    await input.fill(`${home}/ph`)
    await expectPressBox(input)
    const suggestion = strip(page).getByRole("button", { name: "photos", exact: true })
    await expectPressBox(suggestion)
    await suggestion.tap()
    await expect(input).toHaveValue(`${home}/photos/`)
    await expect(suggestion).toHaveCount(0)
    await input.press("Enter")
    await expect(listing(page)).toHaveAttribute("data-folder-path", `${home}/photos`)
  })

  test("Quick Open leaves room to type beside Clear and Cancel at double text", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 860 })
    await mockFiles(page)
    await openFiles(page)
    await strip(page).getByRole("button", { name: "Find files" }).tap()
    const dialog = page.getByRole("dialog", { name: "Find files" })
    const input = dialog.getByRole("combobox")
    await expect(input).toBeFocused()
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"))
    for (const mode of ["Names", "Contents"]) {
      await dialog.getByRole("button", { name: mode, exact: true }).tap()
      await input.fill("long-folder-name-to-find")
      expect((await boxOf(input)).width).toBeGreaterThanOrEqual(96)
      const clear = dialog.getByRole("button", { name: "Clear search" })
      await expectPressBox(clear)
      await clear.tap()
      await expect(input).toHaveValue("")
      await expect(input).toBeFocused()
    }
    await dialog.getByRole("button", { name: "Cancel" }).tap()
    await expect(dialog).toBeHidden()
  })

  test("Quick Open keeps results and all three scopes reachable above the keyboard", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.setViewportSize({ width: 360, height: 740 })
    await mockFiles(page)
    await page.route("**/api/v1/files/find**", (route) =>
      json(route, { hits: [entry("notes.md")], truncated: false }),
    )
    await openFiles(page)
    await listing(page).locator(`[data-entry-path="${home}/photos"] [data-file-name]`).tap()
    await expect(listing(page)).toHaveAttribute("data-folder-path", `${home}/photos`)
    await strip(page).getByRole("button", { name: "Find files" }).tap()
    const dialog = page.getByRole("dialog", { name: "Find files" })
    const input = dialog.getByRole("combobox")
    await input.fill("notes")
    // The software keyboard can shrink and pan only the visual viewport.
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Object.defineProperties(viewport, {
        height: { configurable: true, value: 305 },
        offsetTop: { configurable: true, value: 36 },
      })
      viewport.dispatchEvent(new Event("resize"))
    })
    await expectSearchScreen(dialog, 360, 305, 36)
    await expectPressBox(input)
    await expectPressBox(dialog.getByRole("button", { name: "Cancel" }))
    const scopes = dialog.getByRole("radiogroup", { name: "Search in" })
    const result = dialog.getByRole("option").filter({ hasText: "notes.md" })
    const footer = dialog.locator("[data-slot=pane-footer]")
    expect(await footer.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await expectPressBox(result)
    for (const name of ["This folder", "Home", "Everywhere"]) {
      await expectPressBox(scopes.getByRole("radio", { name, exact: true }))
    }
    await scopes.getByRole("radio", { name: "Home" }).tap()
    await expect(input).toBeFocused()
    await expect(scopes.getByRole("radio", { name: "Home" })).toBeChecked()
    await expectPressBox(result)
    // When even a single result and the footer cannot both fit, scrolling
    // must reach the controls in either direction without moving the dialog.
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Object.defineProperty(viewport, "height", { configurable: true, value: 180 })
      viewport.dispatchEvent(new Event("resize"))
    })
    await expectSearchScreen(dialog, 360, 180, 36)
    await footer.scrollIntoViewIfNeeded()
    await expectPressBox(scopes.getByRole("radio", { name: "Home" }))
    await input.scrollIntoViewIfNeeded()
    await expectPressBox(input)
    await expectSearchScreen(dialog, 360, 180, 36)
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Reflect.deleteProperty(viewport, "height")
      Reflect.deleteProperty(viewport, "offsetTop")
      viewport.dispatchEvent(new Event("resize"))
    })
    for (const viewport of [
      { width: 844, height: 390 },
      { width: 820, height: 1180 },
      { width: 1180, height: 820 },
    ]) {
      await page.setViewportSize(viewport)
      await expect(dialog).toBeInViewport({ ratio: 1 })
      if (viewport.height === 390) await expectSearchScreen(dialog, viewport.width, viewport.height)
      else await expect.poll(async () => (await dialog.boundingBox())?.x).toBeGreaterThan(0)
      await expectPressBox(scopes.getByRole("radio", { name: "Everywhere" }))
      await expectPressBox(result)
      await expectPressBox(dialog.getByRole("button", { name: "Cancel" }))
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    }
    await dialog.getByRole("button", { name: "Cancel" }).tap()
    await expect(dialog).toBeHidden()
  })

  for (const view of ["List", "Tiles"]) {
    test(`${view} opens a folder in one tap, keeps Back's position and selects without entering`, async ({
      page,
    }) => {
      await mockFiles(page)
      const albums = Array.from({ length: 60 }, (_, i) => entry(`album-${i}`, { isDir: true }))
      await page.route("**/api/v1/files/list**", (route) => {
        const dir = new URL(route.request().url()).searchParams.get("path") ?? home
        if (dir !== home) return route.fallback()
        return json(route, {
          path: home,
          parent: "/home",
          entries: [...albums, ...entries],
          roots: ["/"],
        })
      })
      await openFiles(page)
      if (view === "Tiles") {
        await pick(page, "View", "Tiles")
        await expect(listing(page).locator("[data-file-grid]")).toBeVisible()
      }
      const photos = listing(page).locator(`[data-entry-path="${home}/photos"]`)
      const site = listing(page).locator(`[data-entry-path="${home}/site"]`)
      const scroll = listing(page).locator("[data-file-scroll], [data-slot=table-container]")
      await photos.evaluate((el) => el.scrollIntoView({ block: "center" }))
      const before = await scroll.evaluate((el) => el.scrollTop)
      expect(before).toBeGreaterThan(0)
      await photos.locator("[data-file-name]").tap()
      await expect(listing(page)).toHaveAttribute("data-folder-path", `${home}/photos`)
      await page.goBack()
      await expect(photos).toBeInViewport()
      await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBe(before)

      await photos.getByRole("checkbox").tap()
      await expect(photos.getByRole("checkbox")).toBeChecked()
      await stop(page, "Details").tap()
      await expect(inspector(page).getByRole("heading", { name: "photos" })).toBeVisible()
      await stop(page, "Folder").tap()
      await site.locator("[data-file-name]").tap()
      await expect(listing(page).locator('[data-state="selected"]')).toHaveCount(2)
      await photos.tap()
      await site.tap()
      await expect(listing(page).locator('[data-state="selected"]')).toHaveCount(0)
      await expect(listing(page)).toHaveAttribute("data-folder-path", home)
    })
  }

  test("folder colours share one tab stop and each fits a finger", async ({ page }) => {
    const colours: Record<string, string> = {}
    await mockFiles(page, colours, { defaultColour: "blue" })
    await openFiles(page)
    await stop(page, "Details").tap()
    const group = inspector(page).getByRole("radiogroup", { name: "Folder colour" })
    const swatches = group.getByRole("radio")
    await expect(swatches).toHaveCount(9)
    for (const swatch of await swatches.all()) {
      const box = await boxOf(swatch)
      expect(box.width).toBeGreaterThanOrEqual(44)
      expect(box.height).toBeGreaterThanOrEqual(44)
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width)
    }
    const tabStop = group.locator('[tabindex="0"]')
    await expect(tabStop).toHaveAccessibleName("Blue")
    await tabStop.focus()
    for (const [key, name] of [
      ["ArrowLeft", "Graphite"],
      ["Home", "Blue"],
      ["ArrowDown", "Teal"],
      ["ArrowRight", "Green"],
    ]) {
      await page.keyboard.press(key)
      await expect(tabStop).toHaveAccessibleName(name)
      await expect(tabStop).toBeFocused()
      await expect(tabStop).toBeChecked()
      await expect.poll(() => colours[home]).toBe(name === "Blue" ? undefined : name.toLowerCase())
    }
    await expectHeldToTheWindow(page)

    await page.setViewportSize({ width: 320, height: 770 })
    const teal = group.getByRole("radio", { name: "Teal" })
    await teal.scrollIntoViewIfNeeded()
    await expectPressBox(teal)
    await teal.tap()
    await expect(teal).toBeChecked()
    await expect.poll(() => colours[home]).toBe("teal")
    await expectHeldToTheWindow(page)
  })

  test("quick arrow presses keep the last folder colour when the first save is slow", async ({
    page,
  }) => {
    const colours: Record<string, string> = {}
    await mockFiles(page, colours, { defaultColour: "blue" })
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const sent: string[] = []
    await page.route("**/api/v1/files/colours", async (route) => {
      sent.push(route.request().postDataJSON().colour)
      if (sent.length === 1) await gate
      await route.fallback()
    })
    await openFiles(page)
    await stop(page, "Details").tap()
    const group = inspector(page).getByRole("radiogroup", { name: "Folder colour" })
    await group.getByRole("radio", { name: "Blue" }).press("ArrowRight")
    await expect.poll(() => sent).toEqual(["teal"])
    await page.keyboard.press("ArrowRight")
    await expect(group.getByRole("radio", { name: "Green" })).toBeChecked()
    expect(sent).toEqual(["teal"])
    release()
    await expect.poll(() => colours[home]).toBe("green")
    expect(sent).toEqual(["teal", "green"])
  })

  test("selection actions fit a phone and respect reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await mockFiles(page)
    await openFiles(page)
    await pick(page, "View", "Tiles")
    await expect(page.locator("[data-file-grid]")).toBeVisible()
    const listing = page.locator("[data-file-listing]")
    const first = listing.locator("[data-entry-path]").first()
    const before = await first.boundingBox()
    await first.getByRole("checkbox").click()
    const toolbar = page.getByRole("toolbar", { name: "Selection actions" })
    await expect(toolbar).toBeVisible()
    await expect(page.getByText(/^1 item selected/).filter({ visible: true })).toHaveCount(1)
    for (const name of ["Copy", "Cut", "Delete", "Clear the selection"]) {
      await expectPressBox(toolbar.getByRole("button", { name, exact: true }))
    }
    await expectPressBox(toolbar.getByRole("link", { name: "Download .zip" }))
    const box = (await toolbar.boundingBox())!
    expect(box.height).toBeLessThanOrEqual(56)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    expect(await first.boundingBox()).toEqual(before)
    const animation = await toolbar.locator("..").evaluate((el) => ({
      opacity: getComputedStyle(el).opacity,
      transform: getComputedStyle(el).transform,
    }))
    expect(animation.opacity).toBe("1")
    expect(["none", "matrix(1, 0, 0, 1, 0, 0)"]).toContain(animation.transform)
  })

  test("touch long-press opens the entry's verbs and allows ordinary selection", async ({
    page,
  }) => {
    await mockFiles(page)
    await openFiles(page)
    await pick(page, "View", "Tiles")
    await expect(page.locator("[data-file-grid]")).toBeVisible()
    const listing = page.locator("[data-file-listing]")
    const photos = listing.locator(`[data-entry-path="${home}/photos"]`)
    const box = (await photos.boundingBox())!
    await photos.dispatchEvent("pointerdown", {
      pointerType: "touch",
      pointerId: 1,
      clientX: box.x + 30,
      clientY: box.y + 30,
      button: 0,
      bubbles: true,
    })
    await expect(page.getByRole("menuitem", { name: /^Rename/ })).toBeVisible()
    await photos.dispatchEvent("pointerup", { pointerType: "touch", pointerId: 1 })
    await page.keyboard.press("Escape")
    await photos.getByRole("checkbox").click()
    await listing.locator(`[data-entry-path="${home}/site"]`).click()
    await expect(listing.locator('[data-state="selected"]')).toHaveCount(2)
  })

  test("the folder is the whole height under one row of strip, in the same place before it has loaded", async ({
    page,
  }, testInfo) => {
    await mockFiles(page)
    // The listing is held, so the strip and the bar are measured while it loads.
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/files/list**", async (route) => {
      await gate
      await route.fallback()
    })
    await page.goto("/files")
    await expect(strip(page).getByRole("button", { name: /^Find files\b/ })).toBeVisible()
    await risen(page)
    const loading = { strip: await boxOf(strip(page)), bar: await boxOf(bar(page)) }
    release()
    await page.locator("tr[data-entry-path]").first().waitFor()
    await risen(page)
    expect(await boxOf(strip(page))).toEqual(loading.strip)
    expect(await boxOf(bar(page))).toEqual(loading.bar)

    // One row: the way back, where you are, find, New and the rest. Under a
    // finger a compact control is 40 tall (0.9.0), so one row is 40 on the
    // strip's 6px padding and its hairline, 53; a second row would be 90.
    expect(loading.strip.height).toBeLessThanOrEqual(53)
    for (const name of ["Back to previous folder", "Find files", "New", "More"]) {
      await expect(strip(page).getByRole("button", { name, exact: true })).toBeVisible()
    }
    for (const name of [
      "Forward to next folder",
      "Go to parent folder",
      "Refresh",
      "Search inside files",
      "Upload",
      "Arrange",
      "Star this folder",
      "Colour all folders",
      "Places",
      "Hide the sidebar",
      "Hide the details",
    ]) {
      await expect(strip(page).getByRole("button", { name, exact: true })).toBeHidden()
    }
    await expect(strip(page).getByRole("radiogroup", { name: "View" })).toBeHidden()
    // The path shows its end: the folder that is open, not the root above it.
    await expect(
      strip(page).getByRole("button", { name: "operator", exact: true }),
    ).toBeInViewport()

    await expectBarOver(bar(page))
    await expect(stop(page, "Folder")).toHaveAttribute("aria-current", "page")
    await expectFullPane(listing(page), bar(page))
    await expect(places(page)).toBeHidden()
    await expect(inspector(page)).toBeHidden()
    await expectHeldToTheWindow(page)
    await page.screenshot({ path: testInfo.outputPath("files-phone-folder.png") })
  })

  test("places are a pane, and picking one is asking to see it", async ({ page }, testInfo) => {
    await mockFiles(page)
    await openFiles(page)
    await stop(page, "Places").click()
    await expect(places(page)).toBeVisible()
    await expect(listing(page)).toBeHidden()
    for (const name of [/^Starred$/i, "photos", "Unstar photos", "Configuration"]) {
      await expectPressBox(places(page).getByRole("button", { name, exact: true }))
    }
    await expectPressBox(places(page).getByRole("link", { name: "Trash" }))
    await expectFullPane(places(page), bar(page))
    await expectHeldToTheWindow(page)
    await page.screenshot({ path: testInfo.outputPath("files-phone-places.png") })

    await places(page).locator("button[title='/etc']").click()
    await expect(page.getByRole("button", { name: "Folders in /etc" })).toBeVisible()
    await expect(stop(page, "Folder")).toHaveAttribute("aria-current", "page")
    await expect(listing(page)).toBeVisible()
    await expect(places(page)).toBeHidden()

    // The place that is already open changes no address, and still shows it.
    await stop(page, "Places").click()
    await places(page).locator("button[title='/etc']").click()
    await expect(listing(page)).toBeVisible()
    await expect(places(page)).toBeHidden()

    // Leaving by the strip's Back is arriving somewhere too.
    await stop(page, "Places").click()
    await strip(page).getByRole("button", { name: "Back to previous folder" }).click()
    await expect(page.locator(`tr[data-entry-path='${home}/photos']`)).toBeVisible()
    await expect(stop(page, "Folder")).toHaveAttribute("aria-current", "page")
  })

  test("the sidebar and details put away at a desk are still on a phone's bar", async ({
    page,
  }) => {
    await mockFiles(page)
    await page.addInitScript(() => {
      localStorage.setItem("jd.view.state.entry.files.sidebar", "false")
      localStorage.setItem("jd.view.state.entry.files.inspector", "false")
    })
    await openFiles(page)
    await stop(page, "Places").click()
    await expect(places(page).locator("button[title='/etc']")).toBeVisible()
    await stop(page, "Details").click()
    await expect(inspector(page).getByRole("heading", { name: "operator" })).toBeVisible()
  })

  test("details are a pane: what the folder holds as a sentence, and a file's own verbs", async ({
    page,
  }, testInfo) => {
    await mockFiles(page)
    await page.route("**/api/v1/files/preview**", async (route) => {
      const target = new URL(route.request().url()).searchParams.get("path")
      if (target !== home) return route.fallback()
      await json(route, {
        path: home,
        name: "operator",
        modified: now,
        modeOctal: "0755",
        owner: "operator",
        group: "operator",
        kind: "dir",
        size: 0,
        editable: false,
        childCount: 5,
        dirCount: 2,
        fileCount: 3,
      })
    })
    await page.route("**/api/v1/files/usage**", (route) =>
      json(route, {
        path: home,
        bytes: 1.2 * 1024 ** 3,
        files: 340,
        dirs: 28,
        truncated: false,
        largest: [],
      }),
    )
    await openFiles(page)
    await stop(page, "Details").click()
    await expect(inspector(page)).toBeVisible()
    await expect(listing(page)).toBeHidden()
    await expectFullPane(inspector(page), bar(page))
    // A sentence, not two boxed figures; the size joins it once it is measured.
    const counts = inspector(page).locator("[data-slot=folder-counts]")
    await expect(counts).toHaveText("2 folders, 3 files")
    await inspector(page).getByRole("button", { name: "Measure size" }).click()
    await expect(counts).toHaveText("2 folders, 3 files, 1.2 GB")
    await expect(inspector(page)).toContainText("340 files and 28 folders all the way down")
    await expectHeldToTheWindow(page)
    await page.screenshot({ path: testInfo.outputPath("files-phone-details.png") })

    const location = inspector(page).getByRole("navigation", { name: "Location" })
    await location.scrollIntoViewIfNeeded()
    for (const name of ["/", "home"]) {
      await expectPressBox(location.getByRole("button", { name, exact: true }))
    }

    // A file's details are the same pane, with the file's own verbs in it.
    await stop(page, "Folder").click()
    await page.locator(`tr[data-entry-path='${home}/notes.md'] [data-file-name]`).click()
    await stop(page, "Details").click()
    await expect(inspector(page).getByRole("heading", { name: "notes.md" })).toBeVisible()
    await expect(inspector(page).getByRole("link", { name: "Download" })).toBeVisible()
    await inspector(page).getByRole("button", { name: "Edit", exact: true }).click()
    await expect(page.getByRole("dialog", { name: "notes.md", exact: true })).toBeVisible()
  })

  test("Tab keeps each image tool fully visible while cropping", async ({ page }) => {
    await mockFiles(page)
    await mockPicture(page, 440, 250)
    await openFiles(page)
    await page.locator(`tr[data-entry-path='${home}/logo.png'] [data-file-name]`).tap()
    await stop(page, "Details").tap()
    await inspector(page).getByRole("button", { name: "Crop, rotate, resize" }).tap()
    await page.getByRole("button", { name: "Crop", exact: true }).tap()

    // A native Tab can stop with the end of the next tool outside the strip.
    // Apply stands beside Cancel, so the ratio is the stop between it and the next tool.
    const apply = page.getByRole("button", { name: /^Apply \d+×\d+$/ })
    const ratio = page.getByRole("combobox", { name: "Crop aspect ratio" })
    const open = page.getByRole("button", { name: "Open full editor" })
    const original = page.getByRole("button", { name: "Original", exact: true })
    await apply.focus()
    for (const [key, target] of [
      ["Tab", ratio],
      ["Tab", open],
      ["Tab", original],
      ["Shift+Tab", open],
      ["Shift+Tab", ratio],
      ["Shift+Tab", apply],
    ] as const) {
      await page.keyboard.press(key)
      await expect(target).toBeFocused()
      await expect(target).toBeInViewport({ ratio: 1 })
    }
    await page.keyboard.press("Enter")
    await expect(page.getByLabel("Image editing canvas")).toHaveAttribute("width", "352")
    await expectHeldToTheWindow(page)
  })

  test("a submenu stays usable when it cannot fit beside More", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 810 })
    await mockFiles(page)
    await openFiles(page)
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    await page.getByRole("button", { name: "More", exact: true }).tap()
    await page.getByRole("menuitem", { name: "Sort by" }).tap()
    const choices = page.getByRole("menu", { name: "Sort by", exact: true })
    await expectPhoneScreen(choices, "destinations", 320, 810)
    const size = choices.getByRole("menuitemcheckbox", { name: "Size", exact: true })
    await expectPressBox(size)
    await size.tap()
    await expect(choices).toBeHidden()
    await page.getByRole("button", { name: "More", exact: true }).tap()
    await page.getByRole("menuitem", { name: "Sort by" }).tap()
    await expect(choices.getByRole("menuitemcheckbox", { name: /^Size/ })).toBeChecked()
  })

  test("permission bits have separate targets for owner, group and other", async ({ page }) => {
    await mockFiles(page)
    await openFiles(page)
    const row = page.locator(`[data-file-listing] [data-entry-path="${home}/notes.md"]`)
    await row.click({ button: "right" })
    await page.getByRole("menuitem", { name: /Permissions/ }).click()
    const dialog = page.getByRole("dialog", { name: "notes.md" })
    const bits = dialog.getByRole("table").getByRole("checkbox")
    await expect(bits).toHaveCount(9)
    await expectPressBoxes(bits)
    const owner = dialog.getByRole("checkbox", { name: "owner Write" })
    const group = dialog.getByRole("checkbox", { name: "group Write" })
    const checked = await owner.isChecked()
    const neighbour = await group.isChecked()
    const box = (await owner.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 + 20)
    await expect(owner).toBeChecked({ checked: !checked })
    await expect(group).toBeChecked({ checked: neighbour })
    // Empty boxes above checked ones expose a shifted target at the row boundary.
    await dialog.getByRole("textbox", { name: "Octal mode" }).fill("174")
    await expect(owner).not.toBeChecked()
    await expect(group).toBeChecked()
    await expectPressBoxes(bits)
    await dialog.getByRole("button", { name: "Cancel" }).tap()
    await expect(row).toBeFocused()
  })

  test("folder choices take one screen and Back restores the same row", async ({ page }) => {
    await mockFiles(page)
    await openFiles(page)
    const more = page.getByRole("button", { name: "More", exact: true })
    const root = page.getByRole("menu", { name: "More", exact: true })
    const view = root.getByRole("menuitem", { name: "View", exact: true })
    const choices = page.getByRole("menu", { name: "View", exact: true })
    const tiles = choices.getByRole("menuitemcheckbox", { name: "Tiles", exact: true })
    const back = choices.getByRole("menuitem", { name: "Back", exact: true })
    await more.tap()
    await expectPhoneScreen(root, "destinations", PHONE.width, PHONE.height)
    await view.tap()
    await expectPhoneScreen(choices, "destinations", PHONE.width, PHONE.height)
    await expect(page.getByRole("menu")).toHaveCount(1)
    await expect(page.getByRole("menuitem", { name: "Sort by" })).toHaveCount(0)
    await expectPressBox(back)
    await expectPressBox(tiles)
    await back.tap()
    await expect(view).toBeFocused()
    await view.press("ArrowRight")
    await expect(choices.getByRole("menuitemcheckbox").first()).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(view).toBeFocused()

    await view.tap()
    await page.setViewportSize({ width: 844, height: 390 })
    await expectPhoneScreen(choices, "destinations", 844, 390)
    await expectPressBox(tiles)
    await tiles.tap()
    await expect(page.locator("[data-file-grid]")).toBeVisible()
    await expect(more).toBeFocused()
  })

  test("how the wide strip moves and draws the folder is a word in More", async ({ page }) => {
    test.setTimeout(60_000)
    await mockFiles(page)
    const lists: URL[] = []
    page.on("request", (request) => {
      if (request.url().includes("/files/list?")) lists.push(new URL(request.url()))
    })
    await openFiles(page)
    const rows = () =>
      page
        .locator("tr[data-entry-path]")
        .evaluateAll((els) => els.map((el) => el.getAttribute("data-entry-path")!.split("/").pop()))

    const before = lists.length
    await pick(page, "Refresh")
    await expect.poll(() => lists.length).toBeGreaterThan(before)

    await pick(page, "Sort by", "Size")
    await expect.poll(rows).toEqual(["photos", "site", "notes.md", "logo.png", "clip.mp4"])
    await pick(page, "View", "Hidden files")
    await expect
      .poll(() => lists.some((url) => url.searchParams.get("hidden") === "true"))
      .toBe(true)
    await pick(page, "View", "Tiles")
    await expect(page.locator("[data-file-grid]")).toBeVisible()
    await pick(page, "View", "Large tiles")
    await pick(page, "View", "List")
    await expect(page.locator("tr[data-entry-path]").first()).toBeVisible()
  })

  test("and so is what the strip does to the folder itself", async ({ page }) => {
    test.setTimeout(60_000)
    await mockFiles(page)
    const sent: { path: string; body: unknown }[] = []
    page.on("request", (request) => {
      if (request.method() !== "PUT") return
      sent.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() })
    })
    await openFiles(page)

    await pick(page, "Select all")
    await expect(page.getByRole("toolbar", { name: "Selection actions" })).toContainText(
      "5 items selected",
    )
    await page.getByRole("button", { name: "Clear the selection" }).click()

    await pick(page, "Star this folder")
    await expect
      .poll(() => sent.find((call) => call.path.endsWith("/files/bookmarks"))?.body)
      .toEqual({
        bookmarks: [
          { path: `${home}/photos`, name: "photos" },
          { path: home, name: "operator" },
        ],
      })
    await pick(page, "Colour all folders", "Green")
    await expect
      .poll(() => sent.find((call) => call.path.endsWith("/files/colours/default"))?.body)
      .toEqual({ colour: "green" })

    const chooser = page.waitForEvent("filechooser")
    await pick(page, "Upload", "Files…")
    expect((await chooser).isMultiple()).toBe(true)

    await pick(page, "Search inside files")
    const finder = page.getByRole("dialog", { name: "Find files" })
    await expect(finder.getByRole("combobox")).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(finder).toBeHidden()

    await pick(page, "Parent folder")
    await expect.poll(() => new URL(page.url()).searchParams.get("path")).toBe("/home")
  })

  test("the copy notice clears both action bars above the tab bar", async ({ page }) => {
    await mockFiles(page)
    await openFiles(page)
    const actions = page.locator("[data-file-actions]")
    const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Copied 1 item" })
    const clearance = async () => {
      const [notice, controls] = await Promise.all([boxOf(toast), boxOf(actions)])
      return controls.y - notice.y - notice.height
    }
    await page.locator(`tr[data-entry-path='${home}/notes.md']`).getByRole("checkbox").click()
    await page.getByRole("toolbar").getByRole("button", { name: "Copy", exact: true }).click()
    await expect(toast).toHaveAttribute("data-mounted", "true")
    await expect.poll(clearance).toBeGreaterThan(0)
    await page.getByRole("button", { name: "Clear the selection" }).click()
    const forget = page.getByRole("button", { name: "Forget the clipboard" })
    await expect(forget).toBeVisible()
    await expect.poll(clearance).toBeGreaterThan(0)
    await expectPressBox(forget)
    await forget.click()
    await expect(forget).toBeHidden()
    await expect
      .poll(async () => {
        const occupied = await page.evaluate(() =>
          parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue("--bottom-occupied"),
          ),
        )
        return occupied - (PHONE.height - (await boxOf(tabBar(page))).y)
      })
      .toBe(0)
  })

  test("what was cut on a phone is pasted from More, and a long press still opens the folder's verbs", async ({
    page,
  }) => {
    await mockFiles(page)
    const moved: { from: string; to: string }[] = []
    await page.route("**/api/v1/files/move", async (route) => {
      moved.push(route.request().postDataJSON())
      await json(route, { ok: true })
    })
    await openFiles(page)
    await page.locator(`tr[data-entry-path='${home}/notes.md']`).getByRole("checkbox").click()
    await page
      .getByRole("toolbar", { name: "Selection actions" })
      .getByRole("button", { name: "Cut", exact: true })
      .click()
    await page.getByRole("button", { name: "Clear the selection" }).tap()
    await page.locator(`tr[data-entry-path='${home}/photos'] [data-file-name]`).tap()
    await expect(page.getByRole("button", { name: `Folders in ${home}/photos` })).toBeVisible()
    await pick(page, "Paste 1 item")
    await expect
      .poll(() => moved)
      .toEqual([{ from: `${home}/notes.md`, to: `${home}/photos/notes.md`, overwrite: false }])

    // The space between rows, pressed and held.
    const space = await boxOf(listing(page))
    await listing(page).dispatchEvent("pointerdown", {
      pointerType: "touch",
      pointerId: 1,
      clientX: space.x + space.width / 2,
      clientY: space.y + space.height - 80,
      button: 0,
      bubbles: true,
    })
    await expect(page.getByRole("menuitem", { name: "New folder", exact: true })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: "Upload files…", exact: true })).toBeVisible()
  })

  test("a read-only account is offered nothing it cannot do", async ({ page }) => {
    await mockFiles(page)
    await page.route("**/api/v1/auth/session", (route) =>
      json(route, { ...user, capabilities: ["read"] }),
    )
    const writes: string[] = []
    page.on("request", (request) => {
      if (request.method() !== "GET" && request.url().includes("/files/"))
        writes.push(request.url())
    })
    await openFiles(page)
    await expect(strip(page).getByRole("button", { name: "New", exact: true })).toHaveCount(0)
    await page.getByRole("button", { name: "More", exact: true }).click()
    await expect(page.getByRole("menuitem", { name: "Refresh", exact: true })).toBeVisible()
    for (const name of ["Upload", "Star this folder", "Colour all folders"]) {
      await expect(page.getByRole("menuitem", { name, exact: true })).toHaveCount(0)
    }
    await page.keyboard.press("Escape")
    // The details pane has no swatches to recolour the folder with.
    await stop(page, "Details").click()
    await expect(inspector(page).getByRole("heading", { name: "operator" })).toBeVisible()
    await expect(inspector(page).getByRole("radiogroup", { name: "Folder colour" })).toHaveCount(0)
    expect(writes).toEqual([])
  })

  test("the editor opened from the listing has one row of commands too", async ({ page }) => {
    await mockFiles(page)
    const writes: string[] = []
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/v1/files/write") writes.push(request.method())
    })
    await openFiles(page)
    await page.locator(`tr[data-entry-path='${home}/notes.md'] [data-file-name]`).dblclick()
    const sheet = page.getByRole("dialog", { name: "notes.md", exact: true })
    await expect(sheet.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
    await expectPhoneBack(sheet, "Close")
    const toolbar = sheet.locator("[data-slot=editor-toolbar]")
    // One row of compact controls, which are 40 under a finger.
    expect((await boxOf(toolbar)).height).toBe(40)
    await expect(toolbar.getByRole("button", { name: "Open full editor" })).toBeVisible()
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: PHONE.height })
      await expectPressBox(toolbar.getByRole("combobox", { name: "File language" }))
      for (const name of ["Find", "Undo", "Redo", "More editor commands", "Open full editor"]) {
        await expectPressBox(toolbar.getByRole("button", { name, exact: true }))
      }
      expect((await boxOf(toolbar)).height).toBe(40)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    }

    await sheet.locator(".monaco-editor .view-lines").click()
    await expect(sheet.locator(".monaco-editor.focused")).toBeVisible()
    await page.keyboard.insertText("sheet draft")
    const draft = page.getByRole("dialog", { name: /notes\.md.*unsaved/i })
    await draft.getByRole("button", { name: "More editor commands" }).tap()
    await page.getByRole("menuitemcheckbox", { name: "Review the changes" }).tap()
    const code = draft.locator(".monaco-editor")
    const back = await expectPhoneBack(draft, "Back to editing")
    await expect(code).toHaveCount(0)
    await expect(draft).toContainText("sheet draft")
    await back.tap()
    await expect(code).toBeVisible()
    await expect(code).toContainText("sheet draft")
    await expectPhoneBack(draft, "Close")
    await expect(draft.getByRole("button", { name: "Save", exact: true })).toBeEnabled()
    expect(writes).toEqual([])
  })
})

test.describe("the file editor on a phone", () => {
  test.use({ viewport: PHONE, hasTouch: true })

  const bar = (page: Page) => page.getByRole("navigation", { name: "File editor", exact: true })
  const stop = (page: Page, name: string) => bar(page).getByRole("button", { name, exact: true })
  const editor = (page: Page) => page.getByRole("region", { name: "File editor" })
  const tree = (page: Page) => page.getByRole("complementary", { name: "File explorer" })
  const menu = (page: Page) => page.getByRole("button", { name: "More editor commands" })

  async function openEditor(page: Page) {
    await mockFiles(page)
    await page.goto(editorAddress("notes.md"))
    await expect(editor(page).locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
    await expect(editor(page).locator(".monaco-editor")).toContainText("hello")
  }

  test("enlarged text keeps the path, editor commands and Save in reach", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 770 })
    await page.emulateMedia({ reducedMotion: "reduce" })
    await openEditor(page)
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    await page.getByRole("button", { name: /Show full path/ }).tap()
    await expect(page.getByRole("dialog", { name: "File path" })).toContainText("notes.md")
    await page.keyboard.press("Escape")

    const toolbar = editor(page).locator("[data-slot=editor-toolbar]")
    for (const name of ["Find", "Undo", "Redo", "More editor commands"]) {
      await expect(toolbar.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 })
    }
    const saveButton = editor(page).getByRole("button", { name: "Save", exact: true })
    await expect(saveButton).toBeInViewport({ ratio: 1 })
    const panes = await boxOf(bar(page))
    expect((await boxOf(saveButton)).y).toBeGreaterThanOrEqual(panes.y + panes.height)
    await editor(page).getByRole("button", { name: /^Mode/ }).tap()
    const mode = page.getByRole("dialog", { name: "File mode" }).getByRole("textbox")
    expect(await mode.evaluate((input) => input.scrollWidth <= input.clientWidth + 1)).toBe(true)
    await page.keyboard.press("Escape")
    await expectHeldToTheWindow(page)
  })

  test("the touch editor's grouped commands fit portrait and landscape tablets", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await openEditor(page)
    const toolbar = editor(page).locator("[data-slot=editor-toolbar]")
    for (const viewport of [
      { width: 768, height: 1024 },
      { width: 1024, height: 768 },
      { width: 820, height: 1180 },
      { width: 1180, height: 820 },
    ]) {
      await page.setViewportSize(viewport)
      await expect(toolbar).toHaveCSS("height", "40px")
      await expectPressBox(toolbar.getByRole("combobox", { name: "File language" }))
      const names = ["Find", "Undo", "Redo", "More editor commands"]
      if (viewport.width >= 1024)
        names.push("Replace", "Wrap long lines", "Minimap", "Format this document")
      for (const name of names) {
        await expectPressBox(toolbar.getByRole("button", { name, exact: true }))
      }
      await expectHeldToTheWindow(page)
    }
  })

  test("the language menu keeps its cap and fits a short landscape screen", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await openEditor(page)
    const language = editor(page).getByRole("combobox", { name: "File language" })
    const list = page.getByRole("listbox")
    await language.tap()
    await expect(list).toHaveCSS("height", "288px")
    await page.keyboard.press("Escape")
    await expect(list).toHaveCount(0)

    await page.setViewportSize({ width: 844, height: 320 })
    await language.tap()
    await expect(list).toBeInViewport({ ratio: 1 })
    expect((await boxOf(list)).height).toBeLessThan(288)
    const last = list.getByRole("option", { name: "diff", exact: true })
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport({ ratio: 1 })
    await expect(last).toHaveCSS("min-height", "44px")
    await last.tap()
    await expect(language).toHaveText("diff")
  })

  test("choosing a Search result asks before leaving an unsaved file", async ({ page }) => {
    await openEditor(page)
    const file = page.url()
    const code = editor(page).locator(".monaco-editor")
    await code.click()
    await page.keyboard.press("Control+End")
    await page.keyboard.insertText("keep my draft")
    await expect(editor(page)).toContainText("Unsaved changes")

    const leave = page.getByRole("dialog", { name: "Leave without saving?" })
    const chooseFiles = async () => {
      // The editor has the whole screen, so search is opened from a keyboard.
      await expect(navigationButton(page)).toHaveCount(0)
      await page.keyboard.press("Control+k")
      const search = page.getByRole("dialog", { name: "Command palette" })
      await search.getByRole("combobox", { name: "Search dashboard" }).fill("page: files")
      await search.getByRole("option", { selected: true }).filter({ hasText: "Files" }).tap()
      await expect(leave).toBeVisible()
      await expect(search).toHaveCount(0)
    }
    await chooseFiles()
    await leave.getByRole("button", { name: "Cancel", exact: true }).tap()
    await expect(leave).toHaveCount(0)
    await expect(page).toHaveURL(file)
    await expect(code).toContainText("keep my draft")
    await chooseFiles()
    await leave.getByRole("button", { name: "Discard and leave", exact: true }).tap()
    await expect(page).toHaveURL(/\/files(\?|$)/)
  })

  test("Back closes search and the leave question before a draft can be discarded", async ({
    page,
  }) => {
    await mockFiles(page)
    await openFiles(page)
    test.skip(!(await page.evaluate(() => "navigation" in window)), "requires the Navigation API")
    await expect(page).toHaveURL(/\/files\?path=/)
    const folder = page.url()
    await page.locator(`tr[data-entry-path='${home}/notes.md'] [data-file-name]`).dblclick()
    await page.getByRole("button", { name: "Open full editor" }).tap()
    await expect(page).toHaveURL(/\/files\/editor\?/)
    const file = page.url()
    const code = editor(page).locator(".monaco-editor")
    await expect(code).toContainText("hello", { timeout: 20_000 })
    await code.click()
    await page.keyboard.press("Control+End")
    await page.keyboard.insertText("keep my draft")
    await expect(editor(page)).toContainText("Unsaved changes")

    // The router only sees the traversal after Discard.
    const back = () => page.evaluate(() => history.back())
    const search = page.getByRole("dialog", { name: "Command palette" })
    const leave = page.getByRole("dialog", { name: "Leave without saving?" })
    await page.keyboard.press("Control+k")
    await expect(search).toBeVisible()
    await back()
    await expect(search).toHaveCount(0)
    await expect(leave).toHaveCount(0)
    await expect(page).toHaveURL(file)

    await back()
    await expect(leave).toBeVisible()
    await back()
    await expect(leave).toHaveCount(0)
    await expect(code).toContainText("keep my draft")
    await back()
    await leave.getByRole("button", { name: "Cancel", exact: true }).tap()
    await expect(leave).toHaveCount(0)
    await expect(page).toHaveURL(file)
    await expect(editor(page)).toContainText("Unsaved changes")
    await back()
    await leave.getByRole("button", { name: "Discard and leave", exact: true }).tap()
    await expect(page).toHaveURL(folder)
    await page.goForward()
    await expect(page).toHaveURL(file)
    await expect(code).toContainText("hello")
    await expect(code).not.toContainText("keep my draft")
  })

  test("a long path can be read in full without displacing the caret or the save state", async ({
    page,
  }) => {
    await mockFiles(page)
    const folder = "server-logs/" + "archive-".repeat(12)
    const name = "notes.md"
    const path = `${home}/${folder}/${name}`
    await page.goto(editorAddress(`${folder}/${name}`))
    const code = editor(page).locator(".monaco-editor")
    await expect(code).toBeVisible({ timeout: 20_000 })
    await risen(page)
    const trigger = page.getByRole("button", { name: /Show full path/ })
    await expect(trigger).toContainText(`${home}/${folder}`)
    await expect(editor(page)).not.toContainText(home)
    const initial = await boxOf(code)
    await code.click()
    await page.keyboard.insertText("draft")
    const dirty = editor(page).getByText("Unsaved changes", { exact: true })
    await expect(dirty).toBeInViewport()
    expect((await boxOf(code)).y).toBe(initial.y)
    await trigger.tap()
    const reveal = page.getByRole("dialog", { name: "File path" })
    await expect(reveal.getByText(path, { exact: true })).toBeVisible()
    await expect(reveal).toBeFocused()
    await expect(reveal.getByRole("button", { name: "Copy path" })).toBeInViewport()
    expect(await reveal.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.keyboard.press("Escape")
    await expect(reveal).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect(dirty).toBeInViewport()
    await expectHeldToTheWindow(page)
  })

  test("tapping a folder menu again closes it without running a command", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openEditor(page)
    await stop(page, "Files").tap()
    const explorer = tree(page)
    const more = explorer.getByRole("button", { name: "More for this folder", exact: true })
    const checked = page.getByRole("menuitemcheckbox", { name: "Show hidden files" })
    await more.tap()
    await expect(checked).toBeVisible()
    await expect(more).toHaveAttribute("aria-expanded", "true")
    await more.tap()
    await expect(checked).toBeHidden({ timeout: 3000 })
    await expect(more).toHaveAttribute("aria-expanded", "false")
    await expect(explorer.getByPlaceholder("folder name")).toHaveCount(0)
    await expect(explorer).toBeVisible()
  })

  test("the file tree keeps folder and file actions clear of the next tap", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 })
    await openEditor(page)
    await stop(page, "Files").tap()
    const explorer = tree(page)
    for (const name of ["New file in this folder", "Refresh", "More for this folder"]) {
      await expectPressBox(explorer.getByRole("button", { name, exact: true }))
    }
    const folder = explorer.locator(`[data-entry-path="${home}/photos"]`)
    for (const name of ["photos", "New file here", "New folder here", "Delete"]) {
      await expectPressBox(folder.getByRole("button", { name, exact: true }))
    }
    const note = explorer.locator(`[data-entry-path="${home}/notes.md"]`)
    await expectPressBox(note.getByRole("button", { name: "notes.md", exact: true }))
    await expectPressBox(note.getByRole("link", { name: "Download" }))
    await expectPressBox(note.getByRole("button", { name: "Delete" }))
    await expectHeldToTheWindow(page)
    await page.route("**/api/v1/files/trash/check?*", (route) =>
      route.fulfill({ json: { available: true, keepDays: 30 } }),
    )
    const remove = note.getByRole("button", { name: "Delete" })
    await remove.tap()
    const question = page.getByRole("dialog", { name: "Move notes.md to Trash" })
    await expect(question).toContainText(`${home}/notes.md`)
    await expect(question).toContainText("30 days")
    const cancel = question.getByRole("button", { name: "Cancel", exact: true })
    await expect(cancel).toBeFocused()
    await cancel.tap()
    await expect(question).toHaveCount(0)
    await expect(note).toBeVisible()
  })

  test("one pane and a bar, one row of commands, and a draft that outlives a look at the tree", async ({
    page,
  }, testInfo) => {
    await openEditor(page)
    await risen(page)
    await expectBarOver(bar(page))
    await expect(stop(page, "Editor")).toHaveAttribute("aria-current", "page")
    await expect(tree(page)).toBeHidden()
    await expect(page.getByRole("button", { name: /file tree/ })).toBeHidden()
    await expectFullPane(editor(page), bar(page))

    // One row: the language, find, undo and redo, and the menu.
    const toolbar = editor(page).locator("[data-slot=editor-toolbar]")
    // One row of compact controls, which are 40 under a finger.
    expect((await boxOf(toolbar)).height).toBe(40)
    await expect(toolbar.getByRole("combobox", { name: "File language" })).toBeVisible()
    for (const name of ["Find", "Undo", "Redo", "More editor commands"]) {
      await expect(toolbar.getByRole("button", { name, exact: true })).toBeVisible()
    }
    for (const name of [
      "Replace",
      "Wrap long lines",
      "Minimap",
      "Format this document",
      "Review the changes before saving",
      "Discard changes and reload from disk",
    ]) {
      await expect(toolbar.getByRole("button", { name, exact: true })).toBeHidden()
    }
    // The footer is one row as well: the caret's place is said in the line above the code.
    const save = await boxOf(page.getByRole("button", { name: "Save", exact: true }))
    const saveAs = await boxOf(page.getByRole("button", { name: "Save as", exact: true }))
    expect(Math.round(save.y)).toBe(Math.round(saveAs.y))
    const caret = await boxOf(editor(page).getByText(/^Ln 1, Col 1 · 14 B$/))
    const state = await boxOf(editor(page).getByText("Saved to disk"))
    expect(caret.y).toBe(state.y)
    expect(caret.y + caret.height).toBeLessThanOrEqual(
      (await boxOf(editor(page).locator(".monaco-editor"))).y,
    )
    await expectHeldToTheWindow(page)
    await page.screenshot({ path: testInfo.outputPath("editor-phone.png") })

    await editor(page).locator(".monaco-editor").click()
    await page.keyboard.press("Control+End")
    await page.keyboard.insertText("phone draft")
    await expect(editor(page)).toContainText("Unsaved changes")

    // The tree is the other pane, the same height.
    await stop(page, "Files").click()
    await expect(tree(page)).toBeVisible()
    await expect(editor(page)).toBeHidden()
    await expect(page.locator("[data-workbench-header]").getByText("Unsaved changes")).toBeVisible()
    await expectFullPane(tree(page), bar(page))
    await expectHeldToTheWindow(page)
    await page.screenshot({ path: testInfo.outputPath("editor-phone-tree.png") })

    // Back at the editor the draft is as it was left.
    await stop(page, "Editor").click()
    await expect(editor(page).locator(".monaco-editor")).toContainText("phone draft")
    await expect(editor(page)).toContainText("Unsaved changes")

    // Choosing the file that is open is asking to see it, and asks nothing.
    await stop(page, "Files").click()
    await tree(page)
      .getByRole("button", { name: /notes\.md/ })
      .click()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(editor(page).locator(".monaco-editor")).toContainText("phone draft")

    // Another file is asked about first, and staying keeps the draft.
    await stop(page, "Files").click()
    await tree(page)
      .getByRole("button", { name: /logo\.png/ })
      .click()
    await expect(page.getByRole("dialog")).toContainText("Leave without saving?")
    await page.getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(editor(page).locator(".monaco-editor")).toContainText("phone draft")
    await expect(page).toHaveURL(/notes\.md/)
  })

  test("Indentation replaces the commands and returns to the same row after rotation", async ({
    page,
  }) => {
    await openEditor(page)
    const screen = page.getByRole("menu")
    const indent = screen.getByRole("menuitem", { name: /^Indentation/ })
    const back = screen.getByRole("menuitem", { name: "Back", exact: true })
    await menu(page).tap()
    await expectPhoneScreen(screen, "destinations", PHONE.width, PHONE.height)
    await indent.tap()
    await expect(screen).toHaveAccessibleName("Indentation")
    await expect(screen.getByRole("menuitem", { name: "Commands" })).toHaveCount(0)
    await expect(screen.getByRole("menuitemradio").first()).toBeFocused()
    await page.setViewportSize({ width: 844, height: 390 })
    await expectPhoneScreen(screen, "destinations", 844, 390)
    await expectPressBox(back)
    await back.tap()
    await expect(indent).toBeFocused()
    await expect(indent).toBeInViewport({ ratio: 1 })
    await indent.press("ArrowRight")
    await expect(screen).toHaveAccessibleName("Indentation")
    await page.keyboard.press("ArrowLeft")
    await expect(indent).toBeFocused()
    await back.tap()
    await expect(menu(page)).toBeFocused()
  })

  test("the commands the row has no room for are words in its menu", async ({ page }) => {
    await openEditor(page)
    await menu(page).click()
    for (const name of ["Replace", "Format this document", "Smaller text", "Larger text"]) {
      await expect(page.getByRole("menuitem", { name: new RegExp(`^${name}`) })).toBeVisible()
    }
    // Nothing to review or discard yet: drawn, and not offered.
    await expect(page.getByRole("menuitemcheckbox", { name: "Review the changes" })).toBeDisabled()
    await expect(page.getByRole("menuitem", { name: "Discard changes" })).toBeDisabled()

    await page.getByRole("menuitemcheckbox", { name: "Wrap long lines" }).click()
    await menu(page).click()
    await expect(page.getByRole("menuitemcheckbox", { name: "Wrap long lines" })).toBeChecked()

    // The size is pressed more than once, so the menu stays open for it.
    await page.getByRole("menuitem", { name: /^Larger text/ }).click()
    await page.getByRole("menuitem", { name: /^Larger text/ }).click()
    await expect(page.getByRole("menuitem", { name: /^Smaller text/ })).toContainText("15px")
    // (By class: while the menu is open the region behind it is hidden from roles.)
    await expect
      .poll(() =>
        page.locator(".monaco-editor .view-lines").evaluate((el) => getComputedStyle(el).fontSize),
      )
      .toBe("15px")

    await page.getByRole("menuitem", { name: /^Indentation/ }).click()
    await page.getByRole("menuitemradio", { name: "4 spaces" }).click()
    await menu(page).click()
    await expect(page.getByRole("menuitem", { name: /^Indentation/ })).toContainText("4 spaces")

    // The palette opens and keeps the keyboard: the menu closing does not shut it.
    await page.getByRole("menuitem", { name: "Commands", exact: true }).click()
    await expect(page.locator(".quick-input-widget")).toBeVisible()
    await page.keyboard.press("Escape")

    await menu(page).click()
    await page.getByRole("menuitem", { name: "Replace", exact: true }).click()
    await expect(editor(page).getByRole("textbox", { name: "Replace" })).toBeVisible()

    // A draft makes the two that were waiting pressable.
    await page.keyboard.press("Escape")
    await editor(page).locator(".monaco-editor .view-lines").click()
    await page.keyboard.press("Control+End")
    await page.keyboard.insertText("changed")
    await menu(page).click()
    await page.getByRole("menuitemcheckbox", { name: "Review the changes" }).click()
    await expect(editor(page).locator(".monaco-editor")).toBeHidden()
    await expect(editor(page)).toContainText("changed")
  })

  test("a picture's editor keeps its save in reach above the bar", async ({ page }) => {
    await mockFiles(page)
    await mockPicture(page, 320, 180)
    await page.goto(editorAddress("logo.png"))
    await expect(page.getByLabel("Image editing canvas")).toBeVisible()
    await expectBarOver(bar(page))
    await expect(
      page.getByRole("button", { name: "Save over original", exact: true }),
    ).toBeInViewport()
    await expectHeldToTheWindow(page)
  })
})

test.describe("the file editor at a desk", () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test("its commands are grouped, hold still when the draft turns dirty, and a save ends the review", async ({
    page,
  }, testInfo) => {
    await mockFiles(page)
    await page.goto(editorAddress("notes.md"))
    const editor = page.getByRole("region", { name: "File editor" })
    await expect(editor.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
    await expect(editor.locator(".monaco-editor")).toContainText("hello")
    await risen(page)

    // No bar, the tree beside the code.
    await expect(page.getByRole("navigation", { name: "File editor", exact: true })).toBeHidden()
    const explorer = page.getByRole("complementary", { name: "File explorer" })
    const tree = await boxOf(explorer)
    expect((await boxOf(editor)).x).toBeGreaterThanOrEqual(tree.x + tree.width)
    for (const name of ["photos", "notes.md"]) {
      await expectPressBox(explorer.getByRole("button", { name, exact: true }), 24)
    }
    const caret = await boxOf(editor.getByText(/^Ln 1, Col 1 · 14 B$/))
    const saved = await boxOf(editor.getByText("Saved to disk"))
    expect(caret.y).toBe(saved.y)
    expect(caret.y + caret.height).toBeLessThanOrEqual(
      (await boxOf(editor.locator(".monaco-editor"))).y,
    )
    await expect(editor).not.toContainText(`${home}/notes.md`)

    // One row of faces of one height, each idea inside one edge.
    const toolbar = editor.locator("[data-slot=editor-toolbar]")
    expect((await boxOf(toolbar)).height).toBe(32)
    const faces = [
      toolbar.getByRole("combobox", { name: "File language" }),
      ...["Find in this file", "History", "How the text is drawn", "Your changes"].map((name) =>
        toolbar.getByRole("group", { name, exact: true }),
      ),
      toolbar.getByRole("button", { name: "More editor commands" }),
    ]
    const heights = await Promise.all(faces.map(async (face) => (await boxOf(face)).height))
    expect(new Set(heights)).toEqual(new Set([32]))
    // What is set once and left is in the menu, not in the row.
    for (const name of ["Smaller text", "Larger text", "Commands"]) {
      await expect(toolbar.getByRole("button", { name, exact: true })).toHaveCount(0)
    }
    await expect(toolbar.getByRole("combobox", { name: "Indentation" })).toHaveCount(0)
    await toolbar.getByRole("button", { name: "More editor commands" }).click()
    for (const name of [/^Smaller text/, /^Larger text/, /^Indentation/, /^Commands$/]) {
      await expect(page.getByRole("menuitem", { name })).toBeVisible()
    }
    // What the row draws is not said twice.
    await expect(page.getByRole("menuitem", { name: "Replace", exact: true })).toBeHidden()
    await page.keyboard.press("Escape")
    await page.screenshot({ path: testInfo.outputPath("editor-desk.png") })

    // Review and Discard are in the row before there is anything to review,
    // so the first keystroke moves nothing.
    const review = toolbar.getByRole("button", { name: "Review the changes before saving" })
    const discard = toolbar.getByRole("button", { name: "Discard changes and reload from disk" })
    await expect(review).toBeDisabled()
    await expect(discard).toBeDisabled()
    const before = await Promise.all(faces.map((face) => boxOf(face)))
    await editor.locator(".monaco-editor").click()
    await page.keyboard.press("Control+End")
    await page.keyboard.insertText("desk draft")
    await expect(review).toBeEnabled()
    await expect(discard).toBeEnabled()
    expect(await Promise.all(faces.map((face) => boxOf(face)))).toEqual(before)

    // The review is the last look before Save; saving ends it.
    await review.click()
    await expect(toolbar.getByRole("button", { name: "Back to editing" })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await expect(editor.locator(".monaco-editor")).toBeHidden()
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect(editor.locator(".monaco-editor")).toBeVisible()
    await expect(editor.locator(".monaco-editor")).toContainText("desk draft")
    await expect(editor).toContainText("Saved to disk")
    await expect(review).toBeDisabled()
  })
})

test("the editor's commands are drawn before the file is read, and stay put when it lands", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockFiles(page)
  let release = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/files/read**", async (route) => {
    await gate
    await route.fallback()
  })
  await page.goto(editorAddress("notes.md"))
  const editor = page.getByRole("region", { name: "File editor" })
  const toolbar = editor.locator("[data-slot=editor-toolbar]")
  const menu = toolbar.getByRole("button", { name: "More editor commands" })
  await expect(toolbar).toBeVisible()
  await risen(page)
  const waiting = { toolbar: await boxOf(toolbar), menu: await boxOf(menu) }
  // What needs the file waits for it, and nothing is called saved yet.
  await expect(toolbar.getByRole("button", { name: "Find", exact: true })).toBeDisabled()
  await expect(toolbar.getByRole("combobox", { name: "File language" })).toBeDisabled()
  await expect(editor).not.toContainText("Saved to disk")

  release()
  await expect(editor.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await expect(editor).toContainText("Saved to disk")
  await expect(toolbar.getByRole("button", { name: "Find", exact: true })).toBeEnabled()
  await risen(page)
  expect(await boxOf(toolbar)).toEqual(waiting.toolbar)
  expect(await boxOf(menu)).toEqual(waiting.menu)
})

test("a reader's editor is not shown the commands that change a file", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockFiles(page)
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"] }),
  )
  await page.goto(editorAddress("notes.md"))
  const editor = page.getByRole("region", { name: "File editor" })
  await expect(editor.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await expect(editor).toContainText("Read only")
  const toolbar = editor.locator("[data-slot=editor-toolbar]")
  await expect(toolbar.getByRole("button", { name: "Find", exact: true })).toBeVisible()
  await expect(toolbar.getByRole("button", { name: "Wrap long lines" })).toBeVisible()
  for (const name of ["Replace", "Undo", "Redo", "Format this document"]) {
    await expect(toolbar.getByRole("button", { name, exact: true })).toHaveCount(0)
  }
  await expect(toolbar.getByRole("group", { name: "Your changes" })).toHaveCount(0)
  for (const name of ["Save", "Save as", "Apply"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0)
  }
  await toolbar.getByRole("button", { name: "More editor commands" }).click()
  await expect(page.getByRole("menuitem", { name: /^Larger text/ })).toBeVisible()
  for (const name of ["Replace", "Format this document", "Discard changes"]) {
    await expect(page.getByRole("menuitem", { name, exact: true })).toHaveCount(0)
  }
})

test.describe("Files at a desk", () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test("has its columns and no bar, and the inspector says what the folder holds", async ({
    page,
  }) => {
    await mockFiles(page)
    await page.route("**/api/v1/files/preview**", async (route) => {
      const target = new URL(route.request().url()).searchParams.get("path")
      if (target !== home) return route.fallback()
      await json(route, {
        path: home,
        name: "operator",
        modified: now,
        modeOctal: "0755",
        owner: "operator",
        group: "operator",
        kind: "dir",
        size: 0,
        editable: false,
        childCount: 1,
        dirCount: 0,
        fileCount: 1,
      })
    })
    await openFiles(page)
    await risen(page)
    await expect(page.getByRole("navigation", { name: "Files", exact: true })).toBeHidden()
    await expect(page.getByRole("button", { name: "More", exact: true })).toBeHidden()
    const places = await boxOf(page.getByRole("navigation", { name: "Places" }))
    const listing = await boxOf(page.getByRole("region", { name: "Folder contents" }))
    const inspector = page.locator("[data-files-inspector]")
    const details = await boxOf(inspector)
    expect(listing.x).toBeGreaterThanOrEqual(places.x + places.width)
    expect(details.x).toBeGreaterThanOrEqual(listing.x + listing.width)
    // A kind there is none of is left out rather than counted as zero.
    await expect(inspector.locator("[data-slot=folder-counts]")).toHaveText("1 file")
    await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)

    const strip = page.locator("[data-slot='pane-header']").first()
    const crumbs = ["Folders in /", "home", "Folders in /home", "operator", `Folders in ${home}`]
    for (const name of crumbs) {
      await expectPressBox(strip.getByRole("button", { name, exact: true }), 24)
    }
    const location = inspector.getByRole("navigation", { name: "Location" })
    await location.scrollIntoViewIfNeeded()
    for (const name of ["/", "home"]) {
      await expectPressBox(location.getByRole("button", { name, exact: true }), 24)
    }
  })

  test("Details moves into a drawer before the folder loses its working width", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 900 })
    await mockFiles(page)
    await openFiles(page)
    const folder = page.getByRole("region", { name: "Folder contents" })
    const details = page.locator("[data-files-inspector]")
    const toggle = page.getByRole("button", { name: "Show the details" })
    await expect(toggle).toBeVisible()
    await expect(details).toBeHidden()
    expect((await boxOf(folder)).width).toBeGreaterThanOrEqual(480)
    await toggle.click()
    const drawer = page.getByRole("dialog", { name: "Details" })
    await expect(drawer.getByRole("heading", { name: "operator" })).toBeVisible()
    await expect(drawer.locator(":focus")).toHaveCount(1)
    await page.keyboard.press("Escape")
    await expect(drawer).toBeHidden()
    await expect(toggle).toBeFocused()
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(details).toBeVisible()
    await expect(page.getByRole("separator", { name: "Details width" })).toHaveAttribute(
      "aria-valuenow",
      "320",
    )
    expect((await boxOf(folder)).width).toBeGreaterThanOrEqual(480)
  })

  test("in a narrow workspace the bar is drawn, and the strip is still one row", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 640, height: 900 })
    await mockFiles(page)
    await openFiles(page)
    await risen(page)
    const strip = page.locator("[data-slot='pane-header']").first()
    expect((await boxOf(strip)).height).toBeLessThanOrEqual(46)
    const bar = page.getByRole("navigation", { name: "Files", exact: true })
    await expect(bar).toBeVisible()
    // The bar is held to the same edges as the working surface, under its strip.
    const at = await boxOf(bar)
    const frame = await boxOf(page.locator("[data-slot=page]"))
    const area = await boxOf(page.locator("[data-workspace-shell-scroll]"))
    const head = await boxOf(strip)
    expect(Math.round(at.x)).toBe(Math.round(frame.x))
    expect(Math.round(at.x + at.width)).toBe(Math.round(area.x + area.width))
    expect(Math.round(head.y)).toBe(Math.round(frame.y))
    expect(Math.round(at.y)).toBe(Math.round(head.y + head.height))
    await page
      .getByRole("navigation", { name: "Files", exact: true })
      .getByRole("button", { name: "Details" })
      .click()
    await expect(page.locator("[data-files-inspector]")).toBeVisible()
  })
})

for (const phone of [false, true]) {
  test.describe(phone ? "File editor exit on a phone" : "File editor exit on a desktop", () => {
    test.use({
      hasTouch: phone,
      viewport: phone ? PHONE : { width: 1440, height: 900 },
    })

    test("a dirty editor stays on its own page until leaving is confirmed", async ({ page }) => {
      await mockFiles(page)
      let writes = 0
      await page.route("**/api/v1/files/write", (route) => {
        writes++
        return json(route, { ok: true })
      })
      const address = editorAddress("notes.md")
      await page.goto(address)
      const editor = page.getByRole("region", { name: "File editor", exact: true })
      const code = editor.locator(".monaco-editor")
      const back = page.getByRole("button", { name: "Back to Files", exact: true })
      const leave = page.getByRole("dialog", { name: "Leave without saving?" })
      const press = (control: Locator) => (phone ? control.tap() : control.click())
      // Check the browser's close guard without actually closing the page.
      const guardsClose = () =>
        page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))

      await expect(code).toContainText("hello", { timeout: 20_000 })
      await expect(page.getByRole("dialog")).toHaveCount(0)
      expect(await guardsClose()).toBe(false)
      await code.click()
      await page.keyboard.press("Control+End")
      await page.keyboard.insertText("keep this draft")
      await expect(editor).toContainText("Unsaved changes")
      await expect.poll(guardsClose).toBe(true)
      await page.keyboard.press("Escape")
      await expect(page.getByRole("dialog")).toHaveCount(0)
      await expect(page).toHaveURL(address)
      await expect(code).toContainText("keep this draft")

      await press(back)
      await expect(leave).toContainText("not been written to disk")
      await expect(page).toHaveURL(address)
      await press(leave.getByRole("button", { name: "Cancel", exact: true }))
      await expect(leave).toBeHidden()
      await expect(page).toHaveURL(address)
      await expect(code).toContainText("keep this draft")
      expect(await guardsClose()).toBe(true)
      expect(writes).toBe(0)

      await press(back)
      await press(leave.getByRole("button", { name: "Discard and leave", exact: true }))
      await expect(page).toHaveURL("/files?path=" + encodeURIComponent(home))
      await expect(page.getByRole("region", { name: "Folder contents" })).toHaveAttribute(
        "data-folder-path",
        home,
      )
      await expect(editor).toHaveCount(0)
      await expect.poll(guardsClose).toBe(false)
      expect(writes).toBe(0)
    })
  })
}
