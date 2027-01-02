import { expect, test, type Page } from "@playwright/test"
import { deployment } from "./deploy-fixture"
import { tabBar } from "./phone-frame"
import { expectPressBox } from "./press-box"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import { heldResponse } from "./progress-recording"
import { expectTextFits } from "./text-fit"
import { expectGlassBudget } from "./live-glass"

const now = new Date().toISOString()
const pixel =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

type Scene = {
  elements: unknown[]
  appState: Record<string, unknown>
  files: Record<string, unknown>
}
type Put = { name: string; revision: number; scene: Scene; merge?: boolean }
type Refusal = { status: number; code: string; message: string }
type BoardPreview = {
  background: string
  count: number
  elements: Record<string, unknown>[]
  resources: { kind: string; id?: number }[]
}

const isObject = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * The boards API as the Go handler behaves: names are trimmed and required, a
 * scene without elements, appState and files is refused, and a stale revision
 * is a conflict. A mock that accepted anything is how a save that could never
 * succeed against the real server passed this spec. Images a scene still
 * carries are moved into the file store on save, as the handler moves them.
 */
async function mockBoards(page: Page, scene: Scene = { elements: [], appState: {}, files: {} }) {
  const board = {
    name: "Untitled board",
    revision: 1,
    scene,
    puts: [] as Put[],
    refuse: null as Refusal | null,
    deletedWith: null as string | null,
    /** What the server derives from the scene on save; the list draws it. */
    preview: undefined as BoardPreview | undefined,
    files: new Map<string, { type: string; body: Buffer }>(),
    fileReads: [] as string[],
    library: { libraryItems: [] as unknown[], revision: 0 },
    fetched: [] as string[],
    prompts: [] as string[],
  }
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
    const refuse = ({ status, code, message }: Refusal) =>
      json({ error: { code, message } }, status)
    const detail = () => ({ id: 1, name: board.name, revision: board.revision, createdAt: now })
    const fileIds = () => [...board.files.keys()].sort()
    if (path === "/auth/session") {
      return json({
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read", "service.control", "destructive", "system.admin"],
        user: { id: 1, username: "operator", role: "admin", totpEnabled: true },
      })
    }
    if (path === "/boards/" && request.method() === "GET") {
      return json(
        board.deletedWith === null ? [{ ...detail(), updatedAt: now, preview: board.preview }] : [],
      )
    }
    if (path === "/boards/" && request.method() === "POST") {
      return json({ ...detail(), scene: board.scene, updatedAt: now }, 201)
    }
    if (path === "/boards/library" && request.method() === "GET") return json(board.library)
    if (path === "/boards/library" && request.method() === "PUT") {
      const body = request.postDataJSON() as { libraryItems: unknown[]; revision: number }
      if (body.revision !== board.library.revision) {
        return refuse({ status: 409, code: "library_conflict", message: "library changed" })
      }
      board.library = { libraryItems: body.libraryItems, revision: body.revision + 1 }
      return json({ revision: board.library.revision })
    }
    if (path === "/boards/library/fetch") {
      board.fetched.push((request.postDataJSON() as { url: string }).url)
      return json({ type: "excalidrawlib", version: 2, libraryItems: [libraryItem] })
    }
    if (path === "/boards/diagram") {
      board.prompts.push((request.postDataJSON() as { prompt: string }).prompt)
      return json({ mermaid: "flowchart LR\n  web[Storefront] --> db[(Orders)]" })
    }
    const file = path.match(/^\/boards\/1\/files\/(.+)$/)
    if (file && request.method() === "PUT") {
      const known = board.files.has(file[1])
      board.files.set(file[1], {
        type: request.headers()["content-type"],
        body: request.postDataBuffer() ?? Buffer.alloc(0),
      })
      return json({ id: file[1] }, known ? 200 : 201)
    }
    if (file && request.method() === "GET") {
      board.fileReads.push(file[1])
      const stored = board.files.get(file[1])
      if (!stored) return refuse({ status: 404, code: "board_file_not_found", message: "no file" })
      return route.fulfill({ status: 200, contentType: stored.type, body: stored.body })
    }
    if (path === "/system/host") return json({ hostname: "atlas", uptimeSeconds: 7200 })
    if (path === "/system/metrics") {
      return json({ cpu: { totalPercent: 12 }, memory: { usedPercent: 41 }, uptimeSeconds: 7200 })
    }
    if (path === "/boards/1" && request.method() === "GET") {
      return json({ ...detail(), scene: board.scene, fileIds: fileIds(), updatedAt: now })
    }
    if (path === "/boards/1" && request.method() === "PUT") {
      const body = request.postDataJSON() as Put
      board.puts.push(body)
      if (board.refuse) return refuse(board.refuse)
      const name = body.name.trim()
      if (!name) {
        return refuse({
          status: 400,
          code: "bad_request",
          message: "board name must be between 1 and 100 characters",
        })
      }
      const s = body.scene as unknown as Record<string, unknown>
      if (
        !isObject(s) ||
        !Array.isArray(s.elements) ||
        !isObject(s.appState) ||
        !isObject(s.files)
      ) {
        return refuse({
          status: 400,
          code: "bad_request",
          message:
            "board revision and scene are required; scene must contain elements, appState, and files",
        })
      }
      if (!body.merge && body.revision !== board.revision) {
        return refuse({ status: 409, code: "board_conflict", message: "board changed" })
      }
      const files: Record<string, unknown> = {}
      for (const [id, entry] of Object.entries(body.scene.files)) {
        const { mimeType, dataURL } = entry as { mimeType: string; dataURL: string }
        if (typeof dataURL !== "string" || !dataURL.startsWith(`data:${mimeType};base64,`)) {
          files[id] = entry
          continue
        }
        board.files.set(id, { type: mimeType, body: Buffer.from(dataURL.split(",")[1], "base64") })
      }
      board.name = name
      board.scene = { ...body.scene, files }
      board.revision++
      return json({
        ...detail(),
        fileIds: fileIds(),
        ...(body.merge && { remoteElements: [] }),
        updatedAt: now,
      })
    }
    if (path === "/boards/1" && request.method() === "DELETE") {
      board.deletedWith = board.name
      return route.fulfill({ status: 204 })
    }
    if (path === "/databases/fleet") {
      return json({
        connections: [{ id: 7, name: "Orders", driver: "postgres", ok: true }],
        unreachable: [],
        needsCredentials: [],
        checkedAt: now,
      })
    }
    if (path === "/deploy/" && url.searchParams.get("view") === "fleet") {
      return json({ deployments: [{ ...deployment, id: 4, name: "Storefront" }], activeWork: [] })
    }
    if (path === "/deploy/") return json([{ id: 4, name: "Storefront", enabled: true }])
    return json([])
  })
  // A room nobody else is in: the relay never says hello, so the editor saves
  // as it does alone. The live spec below plays the relay itself.
  await page.routeWebSocket(/\/api\/v1\/boards\/\d+\/live/, () => {})
  return board
}

const libraryItem = {
  id: "rack",
  status: "published",
  created: 1,
  name: "Rack",
  elements: [
    {
      type: "rectangle",
      id: "rack-shape",
      x: 0,
      y: 0,
      width: 120,
      height: 200,
      version: 1,
      versionNonce: 1,
      seed: 1,
      isDeleted: false,
      strokeColor: "#1e1e1e",
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: "solid",
      roughness: 1,
      opacity: 100,
      angle: 0,
      groupIds: [],
      frameId: null,
      roundness: null,
      boundElements: null,
      updated: 1,
      link: null,
      locked: false,
    },
  ],
}

async function openBoard(page: Page) {
  await page.goto("/excalidraw/1")
  await expect(page.getByLabel("Drawing name")).toHaveValue("Untitled board")
  await expect(page.locator("canvas").first()).toBeVisible()
}

/** The head bar's menu: everything a drawing can be asked but its one command. */
async function drawingAction(page: Page, name: string) {
  await page.getByRole("button", { name: "Drawing actions" }).click()
  await page.getByRole("menuitem", { name }).click()
}

test("a board opens without saving, keeps its images, and saves inserted live server cards", async ({
  page,
}) => {
  const board = await mockBoards(page, {
    elements: [
      {
        type: "image",
        id: "photo",
        fileId: "pixel",
        status: "saved",
        scale: [1, 1],
        x: 40,
        y: 40,
        width: 64,
        height: 64,
      },
    ],
    appState: { viewBackgroundColor: "#121212" },
    files: { pixel: { id: "pixel", mimeType: "image/png", dataURL: pixel, created: 1 } },
  })
  const externalFonts: string[] = []
  page.on("request", (request) => {
    if (request.url().includes("esm.run/@excalidraw")) externalFonts.push(request.url())
  })

  await page.goto("/excalidraw")
  await page.getByRole("button", { name: "Untitled board", exact: true }).click()
  await expect(page).toHaveURL(/\/excalidraw\/1$/)
  await expect(page.getByLabel("Drawing name")).toHaveValue("Untitled board")
  await expect(page.locator("canvas").first()).toBeVisible()
  // Opening is not an edit. A save here bumped the revision on every visit, so
  // two people merely looking at one board put the second into a conflict.
  await page.mouse.move(600, 500)
  await page.mouse.wheel(0, 200)
  // Fixed wait for a non-event: opening and scrolling a board saves nothing.
  await page.waitForTimeout(1500)
  expect(board.puts).toHaveLength(0)
  await expect(page.getByRole("status")).toContainText("Saved on this server")

  await page.getByRole("button", { name: "Add server item" }).click()
  await page.getByRole("button", { name: /This server/ }).click()
  await page.getByRole("button", { name: "Add server item" }).click()
  await page.getByRole("button", { name: /Storefront/ }).click()
  await page.getByRole("button", { name: "Add server item" }).click()
  await page.getByRole("button", { name: /Orders/ }).click()
  await expect.poll(() => board.scene.elements.length).toBe(4)
  await expect.poll(() => JSON.stringify(board.scene)).toContain('"kind":"server"')
  await expect.poll(() => JSON.stringify(board.scene)).toContain('"kind":"project","resourceId":4')
  await expect.poll(() => JSON.stringify(board.scene)).toContain('"kind":"database","resourceId":7')
  await expect(page.getByRole("status")).toContainText("Saved on this server")
  expect(
    board.scene.elements.filter((e) => (e as { type: string }).type === "embeddable"),
  ).toHaveLength(3)
  // The image left the scene for the file store, sent before the scene that names it.
  expect(board.scene.files).toEqual({})
  expect(board.files.get("pixel")?.type).toBe("image/png")
  expect(board.scene.appState).toMatchObject({ viewBackgroundColor: "#121212" })
  // Each card reads the thing it links now, rather than the words it was placed with.
  const cards = page.locator(".excalidraw__embeddable-container")
  await expect(cards).toHaveCount(3)
  await expect(cards.filter({ hasText: "atlas" })).toContainText("CPU 12%")
  await expect(cards.filter({ hasText: "Storefront" })).toBeVisible()
  await expect(cards.filter({ hasText: "Orders" })).toContainText("Answering")

  const saves = board.puts.length
  await page.reload()
  await expect(page.getByLabel("Drawing name")).toHaveValue("Untitled board")
  await expect(page.locator("canvas").first()).toBeVisible()
  // Fixed wait for a non-event: a reload saves nothing.
  await page.waitForTimeout(1500)
  expect(board.puts).toHaveLength(saves)
  expect(board.fileReads).toContain("pixel")
  await page.setViewportSize({ width: 375, height: 812 })
  await expect(page.getByRole("button", { name: "Add server item" })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  expect(externalFonts).toEqual([])
})

// The editor is the workbench the terminal, Files and Git share: one surface
// held to the window under a head bar that reads back, name, save state, then
// one command and a menu. It had a bar of its own with four equal controls and
// a bin.
test.describe("drawing tools on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 640 } })

  test("tapping the start of a drawing name edits it without going back", async ({ page }) => {
    await mockBoards(page)
    await openBoard(page)
    const name = page.getByLabel("Drawing name")
    const back = page.getByRole("button", { name: "Back to Excalidraw" })
    for (const viewport of [
      { width: 320, height: 640 },
      { width: 568, height: 320 },
    ]) {
      await page.setViewportSize(viewport)
      await expectPressBox(back)
      const box = (await name.boundingBox())!
      await page.touchscreen.tap(Math.ceil(box.x) + 1, Math.floor(box.y + box.height / 2))
      await expect(name).toBeFocused()
      await name.blur()
    }
  })

  test("the tool strip scrolls without losing More tools or covering a menu", async ({ page }) => {
    await mockBoards(page)
    await openBoard(page)
    const menu = page.getByRole("button", { name: "Canvas menu", exact: true })
    const more = page.getByRole("button", { name: "More tools", exact: true })
    await expectPressBox(menu)
    await expectPressBox(more)
    const strip = page.locator(".App-toolbar--mobile > .Stack")
    const first = strip.locator(".ToolIcon").first()
    const last = strip.locator(".ToolIcon").last()
    await expectPressBox(first)
    await strip.evaluate((row) => {
      row.scrollLeft = row.scrollWidth
    })
    await expectPressBox(last)
    await expectPressBox(more)
    await page.setViewportSize({ width: 568, height: 320 })
    await expectPressBox(more)
    await more.tap()
    const tool = page.getByText("Mermaid to Excalidraw", { exact: true })
    await tool.evaluate((item) => item.scrollIntoView({ block: "nearest" }))
    await expect(tool).toBeInViewport({ ratio: 1 })
    await expect
      .poll(() =>
        tool.evaluate((item) => {
          const box = item.getBoundingClientRect()
          return item.contains(
            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
          )
        }),
      )
      .toBe(true)
    await page.keyboard.press("Escape")
    await expectPressBox(menu)
    await menu.tap()
    await expect(page.getByText("Save to this server", { exact: true })).toBeInViewport()
  })
})

for (const touch of [false, true]) {
  test.describe(`drawing actions at double text on ${touch ? "a phone" : "a desk"}`, () => {
    test.use({ hasTouch: touch, isMobile: touch })

    test("the welcome menu clears both toolbars and the save state clears Add", async ({
      page,
    }) => {
      const sizes = touch
        ? [
            { width: 390, height: 844 },
            { width: 844, height: 390 },
          ]
        : [{ width: 1440, height: 900 }]
      await page.setViewportSize(sizes[0])
      await mockBoards(page)
      await openBoard(page)
      await page.addStyleTag({ content: "html { font-size: 200% !important }" })

      const head = page.locator("[data-slot=drawing-workspace] [data-slot=pane-header]").first()
      const add = head.getByRole("button", { name: "Add server item" })
      const status = head.getByRole("status")
      const more = page.getByRole("button", { name: "More tools", exact: true })
      const menu = page.locator(".welcome-screen-menu")
      const actions = menu.getByRole("button")
      await expect(actions).toHaveCount(4)
      await expect(status).toHaveText("Saved on this server")

      for (const size of sizes) {
        await page.setViewportSize(size)
        // Both phone orientations need a second line at double text. A full
        // desktop still has room beside the name, clear of the Add button.
        const tools = head.locator("[data-slot=workbench-tools]")
        if (touch) await expect(tools).toBeVisible()
        else await expect(tools).toHaveCount(0)
        await expectTextFits(status)
        await expect
          .poll(async () => {
            const button = (await add.boundingBox())!
            const saved = (await status.boundingBox())!
            return touch
              ? saved.y >= button.y + button.height
              : saved.x + saved.width <= button.x &&
                  saved.y < button.y + button.height &&
                  saved.y + saved.height > button.y
          })
          .toBe(true)
        await expectPressBox(add, touch ? 44 : 24)
        await expectPressBox(more, touch ? 44 : 24)
        for (const button of await actions.all()) {
          await button.scrollIntoViewIfNeeded()
          await expectPressBox(button)
          await button.click({ trial: true })
        }
        expect(await menu.evaluate((row) => row.scrollWidth <= row.clientWidth)).toBe(true)
      }

      // Excalidraw's default blank dark canvas is #121212. Check each
      // actual label, since the native theme colours its descendants too.
      const ratios = await menu.locator(".welcome-screen-menu-item__text").evaluateAll((labels) => {
        const linear = (v: number) => {
          const n = v / 255
          return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4
        }
        return labels.map((label) => {
          const [r, g, b] = getComputedStyle(label).color.match(/\d+/g)!.map(Number).map(linear)
          return (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) / (linear(18) + 0.05)
        })
      })
      expect(ratios).toHaveLength(4)
      expect(Math.min(...ratios)).toBeGreaterThanOrEqual(4.5)

      await page.setViewportSize(sizes[0])
      await more.click()
      await expect(page.getByText("Mermaid to Excalidraw", { exact: true })).toBeInViewport()
      await page.keyboard.press("Escape")
      await expectPressBox(add, touch ? 44 : 24)
    })
  })
}

test.describe("drawing controls on a touch tablet", () => {
  test.use({ hasTouch: true, viewport: { width: 1366, height: 1024 } })

  test("zoom and Back each keep a full press target", async ({ page }) => {
    await mockBoards(page)
    await openBoard(page)
    for (const width of [1366, 1024]) {
      await page.setViewportSize({ width, height: 768 })
      for (const name of ["Back to Excalidraw", "Zoom out", "Zoom in"]) {
        await expectPressBox(page.getByRole("button", { name, exact: true }))
      }
    }
  })
})

for (const width of [1280, 390]) {
  test(`a drawing is one frame under a head bar with one command, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 })
    const board = await mockBoards(page)
    await openBoard(page)

    const frame = page.locator("[data-slot=drawing-workspace]")
    const area = await page.locator("[data-workspace-shell-scroll]").boundingBox()
    const box = await frame.boundingBox()
    // At every width the surface runs to the sheet's edges with no frame of
    // its own: from `md` up the sheet is its frame, and on a phone the screen
    // is. In the page's gutter with a rounded border, it was a frame 12px
    // inside the window's own (0.9.1).
    expect([box!.x, box!.width]).toEqual([area!.x, area!.width])
    expect(box!.y + box!.height).toBeCloseTo(area!.y + area!.height, 0)
    expect(await frame.evaluate((node) => getComputedStyle(node).borderTopWidth)).toBe("0px")
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    expect(
      await page
        .locator("[data-workspace-shell-scroll]")
        .evaluate((node) => node.scrollHeight <= node.clientHeight),
    ).toBe(true)

    const head = frame.locator("[data-slot=pane-header]").first()
    await expect(head.getByRole("button", { name: "Back to Excalidraw" })).toBeVisible()
    await expect(head.getByLabel("Drawing name")).toHaveValue("Untitled board")
    await expect(head.getByRole("status")).toHaveText("Saved on this server")
    // One command; the rest is behind the menu, and nothing deletes in one press.
    await expect(head.getByRole("button", { name: "Add server item" })).toBeVisible()
    await expect(head.getByRole("button", { name: "Delete drawing" })).toHaveCount(0)
    await expect(head.getByRole("button", { name: "Save", exact: true })).toHaveCount(0)
    const actions = head.getByRole("button", { name: "Drawing actions" })
    await actions.click()
    await expect(page.getByRole("menuitem")).toHaveText(["Save now", "Reload", "Delete drawing"])
    await page.keyboard.press("Escape")
    // The menu hands focus back to its trigger once it has closed. On a loaded
    // runner that lands after the name field below is cleared, blurs it, and
    // the blur puts the saved name back.
    await expect(page.getByRole("menu")).toHaveCount(0)
    await expect(actions).toBeFocused()
    // The canvas is the rest of the frame.
    const canvas = await page.getByLabel("Untitled board drawing canvas").boundingBox()
    const strip = await head.boundingBox()
    expect(Math.round(canvas!.y)).toBe(Math.round(strip!.y + strip!.height))
    expect(Math.round(canvas!.width)).toBe(Math.round(strip!.width))

    // The same height whatever the save state says.
    const height = strip!.height
    await head.getByLabel("Drawing name").fill("")
    await expect(head.getByRole("status")).toHaveText("Name the drawing to save it")
    expect((await head.boundingBox())!.height).toBe(height)
    board.refuse = { status: 500, code: "internal", message: "database is locked" }
    await head.getByLabel("Drawing name").fill("Rack")
    await expect(head.getByRole("status")).toHaveText("Save failed")
    await expect(head.getByRole("button", { name: "Try again" })).toBeVisible()
    expect((await head.boundingBox())!.height).toBe(height)

    const add = head.getByRole("button", { name: "Add server item" })
    await add.click()
    const items =
      width === 390
        ? page.getByRole("dialog", { name: "Add from this server" })
        : page.getByRole("complementary", { name: "Server items" })
    await expect(items.getByRole("button", { name: /This server/ })).toBeVisible()
    if (width === 390) {
      await expectPhoneScreen(items, "task", 390, 800)
      await (await expectPhoneBack(items)).click()
      await expect(add).toBeFocused()
    } else {
      expect(Math.round((await items.boundingBox())!.width)).toBe(320)
      await items.getByRole("button", { name: "Close" }).click()
    }
    await expect(items).toHaveCount(0)
  })
}

test("the arrows slide a drawing with nothing selected, and Excalidraw's own move a selection", async ({
  page,
}) => {
  // WCAG 2.5.7: Excalidraw moves a selection by its arrows, and with nothing
  // selected they did nothing; only Page Up and Page Down slid the drawing.
  await page.setViewportSize({ width: 1280, height: 800 })
  await mockBoards(page)
  await openBoard(page)
  await page.getByRole("button", { name: "Add server item" }).click()
  await page.getByRole("button", { name: /This server/ }).click()
  await expect(page.getByRole("complementary", { name: "Server items" })).toHaveCount(0)
  // A live card is drawn on the page, where the scene puts it.
  const card = page.locator(".excalidraw__embeddable-container").first()
  await expect(card).toBeVisible()
  const where = async () => {
    const box = (await card.boundingBox())!
    return { x: Math.round(box.x), y: Math.round(box.y) }
  }
  const ground = (await page.locator("canvas.interactive").boundingBox())!
  const open = { x: ground.x + 80, y: ground.y + ground.height / 2 }

  // A press on open ground lets go of everything; the arrows then slide.
  await page.mouse.click(open.x, open.y)
  const start = await where()
  await page.keyboard.press("ArrowRight")
  await expect.poll(where).toEqual({ x: start.x - 48, y: start.y })
  await page.keyboard.press("Shift+ArrowDown")
  await expect.poll(where).toEqual({ x: start.x - 48, y: start.y - 240 })

  // In the name field an arrow moves the caret, never the drawing.
  const slid = await where()
  await page.getByLabel("Drawing name").focus()
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.press("ArrowUp")
  expect(await where()).toEqual(slid)

  // Nor in one of Excalidraw's own confirmations, which its state does not
  // name: the drawing slid behind "Reset the canvas".
  await page.mouse.click(open.x, open.y)
  await page.locator("[data-testid=main-menu-trigger]").click()
  await page.getByText("Reset the canvas").click()
  const confirm = page.getByRole("dialog")
  await expect(confirm.getByRole("button", { name: "Confirm" })).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("Shift+ArrowDown")
  await expect(confirm).toBeVisible()
  expect(await where()).toEqual(slid)
  await page.keyboard.press("Escape")
  await expect(confirm).toHaveCount(0)

  // With the card selected the arrows are Excalidraw's: they move it, a
  // pixel at a time, five with Shift, and the drawing stays.
  await page.mouse.click(open.x, open.y)
  await page.keyboard.press("Control+a")
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("Shift+ArrowRight")
  await expect.poll(where).toEqual({ x: slid.x + 6, y: slid.y })
})

test("a single pointer moves a selection from under the drawing, one press at a time", async ({
  page,
}) => {
  // WCAG 2.5.7: Excalidraw moves a selection by a drag or its arrows, and
  // neither is a single press. The buttons are there only while something is.
  await page.setViewportSize({ width: 1280, height: 800 })
  const board = await mockBoards(page, {
    elements: [
      {
        ...libraryItem.elements[0],
        id: "box",
        x: 100,
        y: 100,
        width: 160,
        height: 80,
        backgroundColor: "#a5d8ff",
      },
    ],
    appState: {},
    files: {},
  })
  await openBoard(page)
  const moves = page.getByRole("group", { name: "Move the selection" })
  await expect(moves).toHaveCount(0)
  await expectGlassBudget(page, "a wide drawing with tools, zoom and undo")

  // A press on the shape selects it; the buttons then carry it, the arrows'
  // longer step a press, and it is saved where they left it.
  const ground = (await page.locator("canvas.interactive").boundingBox())!
  // A drawing opens with what is drawn in the middle of its ground.
  await page.mouse.click(ground.x + ground.width / 2, ground.y + ground.height / 2)
  await expect(moves).toBeVisible()
  await expectGlassBudget(page, "a wide drawing with a selection to move")
  await moves.getByRole("button", { name: "Move the selection right" }).click()
  await moves.getByRole("button", { name: "Move the selection down" }).click()
  const saved = () => {
    const box = board.puts
      .at(-1)
      ?.scene.elements.find((element) => (element as { id?: string }).id === "box") as
      { x: number; y: number } | undefined
    return box ? { x: Math.round(box.x), y: Math.round(box.y) } : null
  }
  await expect.poll(saved, { timeout: 15_000 }).toEqual({ x: 140, y: 140 })

  // Let go, and they are gone.
  await page.mouse.click(ground.x + 600, ground.y + 500)
  await expect(moves).toHaveCount(0)
})

test("a Move button under the drawing answers Enter and Space as a button, not as the canvas's keys", async ({
  page,
}) => {
  // The buttons stand inside Excalidraw, which hears every key that comes up
  // through it: Enter opened the selected box's text, and Space was a held
  // slide, and neither press moved the box.
  await page.setViewportSize({ width: 1280, height: 800 })
  const board = await mockBoards(page, {
    elements: [
      {
        ...libraryItem.elements[0],
        id: "box",
        x: 100,
        y: 100,
        width: 160,
        height: 80,
        backgroundColor: "#a5d8ff",
      },
    ],
    appState: {},
    files: {},
  })
  await openBoard(page)
  const ground = (await page.locator("canvas.interactive").boundingBox())!
  // A drawing opens with what is drawn in the middle of its ground.
  await page.mouse.click(ground.x + ground.width / 2, ground.y + ground.height / 2)
  const right = page
    .getByRole("group", { name: "Move the selection" })
    .getByRole("button", { name: "Move the selection right" })
  await right.focus()
  await page.keyboard.press("Enter")
  await page.keyboard.press("Space")
  const saved = () => {
    const box = board.puts
      .at(-1)
      ?.scene.elements.find((element) => (element as { id?: string }).id === "box") as
      { x: number; y: number } | undefined
    return box ? { x: Math.round(box.x), y: Math.round(box.y) } : null
  }
  await expect.poll(saved, { timeout: 15_000 }).toEqual({ x: 180, y: 100 })
  await expect(page.locator("textarea.excalidraw-wysiwyg")).toHaveCount(0)
  await expect(right).toBeFocused()
})

test("a drawing another tab changed can only be read again, and that is the bar's one command", async ({
  page,
}) => {
  const board = await mockBoards(page)
  await openBoard(page)
  board.refuse = { status: 409, code: "board_conflict", message: "board changed" }
  await page.getByLabel("Drawing name").fill("Mine")
  await expect(page.getByRole("status")).toHaveText("Changed in another tab")
  await expect(page.getByRole("button", { name: "Add server item" })).toHaveCount(0)
  // Nothing more is sent while it is stopped.
  const attempts = board.puts.length
  await page.getByRole("button", { name: "Drawing actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Save now" })).toBeDisabled()
  await page.keyboard.press("Escape")
  board.refuse = null
  // The browser asks before it drops what was typed; the reader says yes.
  page.on("dialog", (dialog) => void dialog.accept())
  await page.getByRole("button", { name: "Reload", exact: true }).click()
  await expect(page.getByLabel("Drawing name")).toHaveValue("Untitled board")
  expect(board.puts).toHaveLength(attempts)
})

test("a drawing that is not there is said with Excalidraw's mark and the way back", async ({
  page,
}) => {
  await mockBoards(page)
  await page.route("**/api/v1/boards/1", (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "board_not_found", message: "board not found" } }),
    }),
  )
  for (const address of ["/excalidraw/1", "/excalidraw/not-a-drawing"]) {
    await page.goto(address)
    const state = page.locator("[data-slot=empty-state]")
    await expect(state).toContainText("This drawing is not here")
    await expect(state.locator('img[src="/logos/excalidraw.svg"]')).toBeVisible()
    await expect(state.getByRole("link", { name: "Back to drawings" })).toHaveAttribute(
      "href",
      "/excalidraw",
    )
    // Not a failure: nothing red, nothing to retry.
    await expect(page.locator("[data-slot=error-state]")).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0)
    await expect(page.getByText("board not found")).toHaveCount(0)
  }
})

test("a drawing that could not be read can be read again or left", async ({ page }) => {
  await mockBoards(page)
  let fail = true
  await page.route("**/api/v1/boards/1", (route) =>
    fail
      ? route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "internal", message: "database is locked" } }),
        })
      : route.fallback(),
  )
  await page.goto("/excalidraw/1")
  await expect(page.getByRole("alert").filter({ hasText: "database is locked" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Back to drawings" })).toHaveAttribute(
    "href",
    "/excalidraw",
  )
  fail = false
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByLabel("Drawing name")).toHaveValue("Untitled board")
})

test("an account that can only read sees the drawing and no control it cannot use", async ({
  page,
}) => {
  await mockBoards(page)
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read"],
        user: { id: 2, username: "reader", role: "viewer", totpEnabled: true },
      }),
    }),
  )
  await page.goto("/excalidraw")
  await expect(page.getByRole("list", { name: "Drawings" })).toBeVisible()
  await expect(page.getByRole("button", { name: "New drawing" })).toHaveCount(0)
  await openBoard(page)
  await expect(page.getByLabel("Drawing name")).toHaveAttribute("readonly", "")
  await expect(page.getByRole("button", { name: "Add server item" })).toHaveCount(0)
  await page.getByRole("button", { name: "Drawing actions" }).click()
  await expect(page.getByRole("menuitem")).toHaveText(["Reload"])
})

test("the name is saved trimmed, never blank, Ctrl+S saves now, and delete uses ordinary confirmation", async ({
  page,
}) => {
  const board = await mockBoards(page)
  const downloads: string[] = []
  page.on("download", (download) => downloads.push(download.suggestedFilename()))
  await openBoard(page)
  const name = page.getByLabel("Drawing name")
  const status = page.getByRole("status")

  await name.fill("")
  await expect(status).toContainText("Name the drawing to save it")
  // Fixed wait for a non-event: an empty name is not saved.
  await page.waitForTimeout(1500)
  expect(board.puts).toHaveLength(0)
  await name.blur()
  await expect(name).toHaveValue("Untitled board")
  await expect(status).toContainText("Saved on this server")

  await name.fill("  Ops map  ")
  const saved = page.waitForRequest((request) => request.method() === "PUT", { timeout: 600 })
  await page.keyboard.press("ControlOrMeta+s")
  await saved
  await expect(status).toContainText("Saved on this server")
  expect(board.name).toBe("Ops map")
  expect(downloads).toEqual([])
  await name.blur()
  await expect(name).toHaveValue("Ops map")

  // On a Russian layout the S key reports "ы"; the browser still saves the
  // page on Ctrl+S, so the board has to answer to the physical key.
  await name.fill("Ops map 2")
  const russian = page.waitForRequest((request) => request.method() === "PUT", { timeout: 600 })
  await name.dispatchEvent("keydown", { key: "ы", code: "KeyS", ctrlKey: true, bubbles: true })
  await russian
  await expect.poll(() => board.name).toBe("Ops map 2")

  await drawingAction(page, "Delete drawing")
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByPlaceholder("Type the phrase above")).toHaveCount(0)
  await dialog.getByRole("button", { name: "Delete drawing" }).click()
  await expect(page).toHaveURL(/\/excalidraw$/)
  expect(board.deletedWith).toBe("Ops map 2")
  await expect(page.getByText("Start your first drawing")).toBeVisible()
  await expect(page.getByRole("button", { name: "New drawing" })).toHaveCount(1)
})

test("a failed save lets the operator leave on purpose, and a board deleted elsewhere stops autosave", async ({
  page,
}) => {
  const board = await mockBoards(page)
  await openBoard(page)
  const name = page.getByLabel("Drawing name")
  const status = page.getByRole("status")

  board.refuse = { status: 500, code: "internal", message: "database is locked" }
  await name.fill("Rack layout")
  await expect(status).toContainText("Save failed")
  await page.getByRole("button", { name: "Back to Excalidraw" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("Leave without saving?")
  await expect(dialog.getByRole("button", { name: "Stay" })).toBeFocused()
  await dialog.getByRole("button", { name: "Stay" }).click()
  await expect(page).toHaveURL(/\/excalidraw\/1$/)
  const failure = page.getByText("Drawing was not saved")
  // Back retries the save. Sonner keeps the first failure in the DOM through
  // its exit transition, then only the retry's failure should remain.
  await expect(failure).toHaveCount(1)
  await expect(failure).toBeVisible()

  // A save that failed offers the way to try it again beside its words.
  board.refuse = null
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(status).toContainText("Saved on this server")
  await expect(failure).toBeHidden()
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0)
  expect(
    await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }),
  ).toBe(false)

  board.refuse = { status: 404, code: "board_not_found", message: "board not found" }
  await name.fill("Rack layout 2")
  await expect(status).toContainText("This drawing was deleted")
  const attempts = board.puts.length
  await name.fill("Rack layout 3")
  // Fixed wait for a non-event: a deleted drawing is not saved again.
  await page.waitForTimeout(1500)
  expect(board.puts).toHaveLength(attempts)
  expect(
    await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }),
  ).toBe(true)

  await page.getByRole("button", { name: "Back to Excalidraw" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Leave without saving" }).click()
  await expect(page).toHaveURL(/\/excalidraw$/)
})

test("the list draws each drawing, names what it links to, and the old address lands on it", async ({
  page,
}) => {
  const board = await mockBoards(page)
  board.name = "Production map"
  board.preview = {
    background: "#ffffff",
    count: 3,
    elements: [
      { type: "rectangle", x: 0, y: 0, w: 240, h: 110, stroke: "#1971c2", fill: "#a5d8ff" },
      { type: "text", x: 20, y: 40, w: 200, h: 30, text: "api", fontSize: 24, fontFamily: 5 },
      {
        type: "arrow",
        x: 240,
        y: 55,
        w: 160,
        h: 0,
        endArrow: true,
        points: [
          [0, 0],
          [160, 0],
        ],
      },
    ],
    resources: [{ kind: "server" }, { kind: "project", id: 4 }, { kind: "database", id: 7 }],
  }
  // Boards became Excalidraw; a bookmark to the old page still arrives.
  await page.goto("/boards")
  await expect(page).toHaveURL(/\/excalidraw$/)
  await expect(page.getByRole("link", { name: "Excalidraw", exact: true })).toBeVisible()

  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity).toContainText("Excalidraw")
  await expect(identity).toContainText("1 drawing")
  await expect(identity).toContainText("3 shapes")
  await expect(identity).toContainText("3 server items linked")
  await expect(identity).not.toContainText(/Production map|edited/)
  await expect(identity.getByRole("button", { name: "New drawing" })).toHaveText("New")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)

  const card = page.getByRole("list", { name: "Drawings" }).locator(":scope > li")
  const title = card.locator("svg text", { hasText: "api" })
  await expect(title).toHaveCount(1)
  // An unversioned font URL serves the app shell with a successful status.
  // Ask the browser to decode the face used by the drawing itself.
  const faces = await title.evaluate(async (word) => {
    const [drawing] = getComputedStyle(word).fontFamily.split(",")
    const loaded = await document.fonts.load(`16px ${drawing}`, word.textContent ?? "")
    return loaded.map((face) => face.family.replaceAll('"', ""))
  })
  expect(faces).toContain("Excalidraw Virgil")
  await expect(card).toContainText("edited")
  await expect(card).toContainText("Links this server, Storefront and Orders")

  await card.getByRole("button", { name: "Production map", exact: true }).click()
  await expect(page).toHaveURL(/\/excalidraw\/1$/)
})

test.describe("drawing on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test("the tabs can leave a drawing while its read is still pending", async ({ page }) => {
    const { name, revision, scene } = await mockBoards(page)
    const board = { id: 1, name, revision, scene, fileIds: [], createdAt: now, updatedAt: now }
    const read = await heldResponse(page, "/boards/1", board, 200, "GET")
    try {
      await page.goto("/excalidraw/1")
      await expect.poll(read.calls).toBeGreaterThan(0)
      const exit = tabBar(page).getByRole("link", { name: "Overview" })
      await expect(exit).toBeInViewport()
      await exit.tap()
      await expect(page).toHaveURL(/\/$/)
    } finally {
      read.release()
    }
  })

  test("a populated preview and a long drawing name share the width with the card menu", async ({
    page,
  }) => {
    const board = await mockBoards(page)
    board.name = "Production map for " + "east-".repeat(16)
    board.preview = {
      background: "#ffffff",
      count: 1,
      resources: [],
      elements: [{ type: "text", x: 0, y: 0, w: 240, h: 34, text: "Gateway", fontSize: 22 }],
    }
    await page.goto("/excalidraw")
    const card = page.getByRole("list", { name: "Drawings" }).locator("[data-slot=open-card]")
    const open = card.getByRole("button", { name: board.name, exact: true })
    const menu = card.getByRole("button", { name: `More for ${board.name}`, exact: true })
    await expect(card.locator("svg text", { hasText: "Gateway" })).toBeInViewport()
    await expect(open).toHaveText(board.name)
    await expectPressBox(menu)
    await expect(card).toContainText("edited")
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await open.tap()
    await expect(page.getByLabel("Drawing name")).toHaveValue(board.name)
    await expect(page.getByRole("button", { name: "Back to Excalidraw" })).toBeInViewport()
    await expect(tabBar(page)).toHaveCount(0)
  })

  test("the server item picker stays a full screen through rotation and Back returns to the drawing", async ({
    page,
  }) => {
    await mockBoards(page)
    await openBoard(page)
    const add = page.getByRole("button", { name: "Add server item" })
    const items = page.getByRole("dialog", { name: "Add from this server" })
    await add.tap()
    await expectPhoneScreen(items, "task", 390, 844)
    await expect(add).toHaveCount(0)
    for (const name of ["Host", "Deployments", "Databases"]) {
      await expect(items.getByRole("heading", { name, exact: true })).toBeVisible()
    }
    await page.setViewportSize({ width: 844, height: 390 })
    await expectPhoneScreen(items, "task", 844, 390)
    await (await expectPhoneBack(items)).tap()
    await expect(items).toHaveCount(0)
    await expect(add).toBeFocused()
    await expect(page.locator(".excalidraw__embeddable-container")).toHaveCount(0)
    await add.tap()
    await expectPhoneScreen(items, "task", 844, 390)
    await items.getByRole("button", { name: /This server/ }).tap()
    await expect(items).toHaveCount(0)
    await expect(page.locator(".excalidraw__embeddable-container")).toHaveCount(1)
  })

  test("New shares the title row and the first insertion clears only the prompt", async ({
    page,
  }) => {
    await mockBoards(page)
    await page.goto("/excalidraw")
    const header = page.getByRole("region", { name: "About Excalidraw" })
    const create = header.getByRole("button", { name: "New drawing" })
    await expect(create).toBeInViewport({ ratio: 1 })
    const title = (await header.getByText("Excalidraw", { exact: true }).boundingBox())!
    const command = (await create.boundingBox())!
    expect(Math.abs(title.y + title.height / 2 - (command.y + command.height / 2))).toBeLessThan(1)
    await expect(header).not.toContainText(/Untitled board|edited/)
    await expect(page.getByText(/edited /)).toHaveCount(1)
    await create.tap()
    await expect(page).toHaveURL(/\/excalidraw\/1$/)

    const prompt = page.getByText("Draw this server", { exact: true })
    await expect(prompt).toBeVisible()
    const menu = page.locator(".welcome-screen-menu")
    await expect(menu.getByRole("button", { name: "Describe a diagram" })).toBeInViewport()
    await expect(menu.getByRole("button", { name: "Open", exact: true })).toBeInViewport()
    const toolbar = page.locator(".App-toolbar--mobile")
    await expect(toolbar).toBeVisible()
    const before = await toolbar.boundingBox()
    await menu.getByRole("button", { name: /Add a project/ }).tap()
    const items = page.getByRole("dialog", { name: "Add from this server" })
    await expectPhoneScreen(items, "task", 390, 844)
    await items.getByRole("button", { name: /This server/ }).tap()
    await expect(items).toHaveCount(0)
    await expect(page.locator(".excalidraw__embeddable-container")).toHaveCount(1)
    await expect(prompt).toHaveCount(0)
    await expect(toolbar).toBeVisible()
    expect(await toolbar.boundingBox()).toEqual(before)
  })
})

test("drawing navigation keeps later edits when a drained save fails", async ({ page }) => {
  await mockBoards(page)
  const writes: Put[] = []
  let release = () => {}
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/v1/boards/1", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    writes.push(route.request().postDataJSON() as Put)
    if (writes.length === 1) {
      await pending
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ name: writes[0].name, revision: 2 }),
      })
    }
    return route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "unavailable", message: "Second save failed" } }),
    })
  })
  await page.goto("/excalidraw/1")
  const name = page.getByLabel("Drawing name")
  await expect(name).toHaveValue("Untitled board")
  await name.fill("First revision")
  await page.getByRole("button", { name: "Back to Excalidraw" }).click()
  await expect.poll(() => writes.length).toBe(1)
  await name.fill("Latest revision")
  release()
  await expect(page.getByRole("dialog", { name: "Leave without saving?" })).toBeVisible()
  expect(writes[1].name).toBe("Latest revision")
  await expect(page).toHaveURL(/\/excalidraw\/1$/)
  await page.getByRole("button", { name: "Stay", exact: true }).click()
  await expect(name).toHaveValue("Latest revision")
})

test("drawing drafts survive failed saves, sidebar and palette exits, and history traversal", async ({
  page,
}) => {
  const board = await mockBoards(page)
  board.refuse = { status: 503, code: "unavailable", message: "Save temporarily unavailable" }
  await openBoard(page)
  await page.getByLabel("Drawing name").fill("Retained drawing draft")
  await expect(page.getByRole("status")).toContainText("Save failed")
  await page.locator('a[href="/files"]').first().click()
  await expect(page).toHaveURL(/\/files$/)
  expect(
    await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }),
  ).toBe(true)
  await page.goBack()
  await expect(page.getByLabel("Drawing name")).toHaveValue("Retained drawing draft")
  expect(board.name).toBe("Untitled board")
  await page
    .locator('[data-slot="sidebar-header"]')
    .getByRole("button", { name: /Search/ })
    .focus()
  await page.keyboard.press("Control+k")
  const palette = page.getByRole("dialog", { name: "Command palette" })
  await palette.getByRole("combobox").fill("page: files")
  await palette.getByRole("option", { name: /Files/i }).first().click()
  await expect(page).toHaveURL(/\/files$/)
  await page.goBack()
  await expect(page.getByLabel("Drawing name")).toHaveValue("Retained drawing draft")
  board.refuse = null
  await drawingAction(page, "Save now")
  await expect(page.getByRole("status")).toContainText("Saved on this server")
  expect(board.name).toBe("Retained drawing draft")
})

test("returning to a drawing waits for departing saves and keeps the acknowledged revision", async ({
  page,
}) => {
  const board = await mockBoards(page)
  let release = () => {}
  const firstResponse = new Promise<void>((resolve) => {
    release = resolve
  })
  let writes = 0
  await page.route("**/api/v1/boards/1", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    writes++
    if (writes === 1) {
      const body = route.request().postDataJSON() as Put
      await firstResponse
      board.name = body.name
      board.scene = body.scene
      board.revision = 2
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ id: 1, name: body.name, revision: 2 }),
      })
    }
    if (writes === 2)
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "unavailable", message: "Later save failed" } }),
      })
    return route.fallback()
  })
  await openBoard(page)
  await page.getByLabel("Drawing name").fill("First snapshot")
  await drawingAction(page, "Save now")
  await expect.poll(() => writes).toBe(1)
  await page.getByLabel("Drawing name").fill("Newer retained snapshot")
  await page.locator('a[href="/files"]').first().click()
  await expect(page).toHaveURL(/\/files$/)
  await page.goBack()
  await expect(page.getByLabel("Drawing name")).toHaveCount(0)
  release()
  await expect(page.getByLabel("Drawing name")).toHaveValue("Newer retained snapshot")
  await expect(page.getByRole("status")).toContainText("Save failed")
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByRole("status")).toContainText("Saved on this server")
  expect(board.name).toBe("Newer retained snapshot")
  expect(board.puts.at(-1)?.revision).toBe(2)
})

for (const width of [390, 1440]) {
  test.describe(`Library import at ${width}px`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, hasTouch: width === 390 })

    test("the library is kept on the server, and a pack from the library site is added through it", async ({
      page,
    }) => {
      const board = await mockBoards(page)
      const pack = "https://libraries.excalidraw.com/libraries/ops/racks.excalidrawlib"
      const prompts: string[] = []
      page.on("dialog", (dialog) => {
        prompts.push(dialog.message())
        void dialog.accept()
      })
      // The library site sends the pack back in the address; the token is
      // another editor's, so this one asks before adding it.
      await page.goto(`/excalidraw/1#addLibrary=${encodeURIComponent(pack)}&token=another-tab`)
      await expect(page.getByLabel("Drawing name")).toHaveValue("Untitled board")
      await expect.poll(() => board.fetched).toEqual([pack])
      await expect.poll(() => board.library.revision).toBe(1)
      expect(prompts).toHaveLength(1)
      expect(board.library.libraryItems).toEqual([expect.objectContaining({ id: "rack" })])
      // The hand-off leaves no trace, or a reload would add the pack again.
      expect(new URL(page.url()).hash).toBe("")

      await page.reload()
      await expect(page.getByLabel("Drawing name")).toHaveValue("Untitled board")
      // Fixed wait for a non-event: the pack is not fetched again on a reload.
      await page.waitForTimeout(1500)
      expect(board.fetched).toHaveLength(1)
      expect(board.library.revision).toBe(1)
    })
  })
}

test("editors on one drawing see each other's changes and save by merging them", async ({
  page,
}) => {
  const board = await mockBoards(page)
  const frames: Record<string, unknown>[] = []
  let relay: { send: (message: string) => void } | undefined
  await page.routeWebSocket(/\/api\/v1\/boards\/1\/live/, (socket) => {
    relay = socket
    socket.onMessage((message) => frames.push(JSON.parse(String(message))))
    socket.send(
      JSON.stringify({
        type: "hello",
        you: "me",
        peers: [{ id: "ana", user: "ana", name: "Ana", canWrite: true }],
      }),
    )
  })
  await openBoard(page)
  await expect(page.getByText("Live with Ana")).toBeVisible()

  // Ana's rectangle is drawn here and left to Ana to save.
  relay!.send(
    JSON.stringify({
      type: "scene",
      from: "ana",
      elements: [
        {
          type: "rectangle",
          id: "ana-box",
          x: 80,
          y: 80,
          width: 120,
          height: 80,
          version: 3,
          versionNonce: 9,
        },
      ],
    }),
  )
  // Fixed wait for a non-event: a change from the room saves nothing here.
  await page.waitForTimeout(1500)
  expect(board.puts).toHaveLength(0)

  // A change made here goes to the room as it is made, and the save merges.
  await page.getByLabel("Drawing name").fill("Shared map")
  await page.getByRole("button", { name: "Add server item" }).click()
  await page.getByRole("button", { name: /This server/ }).click()
  await expect
    .poll(() =>
      frames.some(
        (frame) =>
          frame.type === "scene" &&
          (frame.elements as { type: string }[]).some((element) => element.type === "embeddable"),
      ),
    )
    .toBe(true)
  await expect.poll(() => board.puts.at(-1)?.merge).toBe(true)
  expect(board.puts.at(-1)!.scene.elements).toContainEqual(
    expect.objectContaining({ id: "ana-box" }),
  )
  expect(board.name).toBe("Shared map")

  // Somebody who joins is sent the scene, since the relay keeps none.
  relay!.send(
    JSON.stringify({
      type: "joined",
      peer: { id: "ion", user: "ion", name: "Ion", canWrite: false },
    }),
  )
  await expect
    .poll(() => frames.some((frame) => frame.type === "scene" && frame.to === "ion"))
    .toBe(true)
  await expect(page.getByText("Live with Ana and Ion")).toBeVisible()

  relay!.send(JSON.stringify({ type: "deleted" }))
  await expect(page.getByRole("status")).toContainText("This drawing was deleted")
})

test("an empty drawing offers what to draw, the menu stays on this server, and a description becomes a diagram", async ({
  page,
}) => {
  const board = await mockBoards(page)
  await openBoard(page)
  await expect(page.getByText("Draw this server", { exact: true })).toBeVisible()

  await page.getByRole("button", { name: /Add a project, database or this server/ }).click()
  await expect(page.getByRole("complementary", { name: "Server items" })).toBeVisible()
  await page.getByRole("button", { name: "Close" }).click()

  // Excalidraw draws these three with no name, a second page footer and a
  // label that is not the words on the button; the page names them (A11Y-22).
  await expect(page.locator(".excalidraw footer")).toHaveAttribute("role", "presentation")
  await expect(page.getByRole("button", { name: "100%", exact: true })).toHaveAttribute(
    "title",
    "Reset zoom",
  )
  await page.getByRole("button", { name: "Canvas menu", exact: true }).click()
  const menu = page.locator(".dropdown-menu")
  await expect(menu).toContainText("Save to this server")
  await expect(menu).not.toContainText(/GitHub|Discord|Follow us/)
  await page.keyboard.press("Escape")

  await page.getByRole("button", { name: /Describe a diagram/ }).click()
  await page.locator(".ttd-dialog textarea").fill("Storefront talks to the Orders database")
  await page.getByRole("button", { name: /Generate/ }).click()
  await expect.poll(() => board.prompts).toEqual(["Storefront talks to the Orders database"])
  // Excalidraw draws the Mermaid preview itself, under this page's CSP.
  await expect(
    page
      .locator(
        ".ttd-dialog-output-canvas-container svg, .ttd-dialog-output-canvas-container canvas",
      )
      .first(),
  ).toBeVisible()
  await page.getByRole("button", { name: /Insert/ }).click()
  await expect
    .poll(() => (board.scene.elements as { type: string }[]).map((element) => element.type).sort())
    .toEqual(expect.arrayContaining(["arrow", "rectangle", "text"]))
})
