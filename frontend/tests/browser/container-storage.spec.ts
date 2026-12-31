import { expect, test, type Page } from "@playwright/test"
import { N8N, STANDALONE } from "./container-page-fixture"
import { BIND, BIND_REAL, mockContainerStorage, OUTSIDE, VOLUME } from "./container-storage-fixture"
import { expectPressBox } from "./press-box"
import { risen, stillFrame } from "./risen"
import { rowHeights } from "./row-heights"

/**
 * A container's Storage tab is the Files manager held inside its mounts: the
 * mounts where Files has its places, each opened in the same manager, which
 * may not climb out of the mount and leaves the Files page's own address and
 * remembered folder alone.
 */

const STORAGE = `/docker/containers/${N8N}?tab=mounts`
const row = (page: Page, path: string) =>
  page.locator(`[data-file-listing] [data-entry-path="${path}"]`)
const mounts = (page: Page) => page.getByRole("navigation", { name: "Mounts" })

/** Longer than the time in which the browser counts a second tap as the first one's pair. */
const DOUBLE_TAP_MS = 500

async function openStorage(page: Page, width = 1440) {
  const mock = await mockContainerStorage(page)
  await page.setViewportSize({ width, height: 900 })
  await page.goto(STORAGE)
  await row(page, `${VOLUME}/database.sqlite`).waitFor()
  return mock
}

test("the first mount's folder is open with the tab, named as the container sees it", async ({
  page,
}) => {
  await openStorage(page)
  const list = mounts(page)
  // Four mounts, and the place for what nothing keeps.
  await expect(list.getByRole("listitem")).toHaveCount(5)
  await expect(list.locator("[aria-current=location]")).toContainText("/home/node/.n8n")
  await expect(list.getByText("automations_n8n_data")).toBeVisible()
  await expect(list.getByText("Memory", { exact: true })).toBeVisible()
  // The crumbs start at the mount, by the path inside the container.
  const strip = page.locator("[data-files-workspace] [data-slot=pane-header]").first()
  await expect(strip.getByRole("button", { name: "/home/node/.n8n", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Type a path" })).toHaveCount(0)
  // What only Files does is not offered here.
  await expect(page.getByRole("button", { name: "Star this folder" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Places" })).toHaveCount(0)
  // Nor on a folder's own menu: a star is a place in Files' sidebar.
  await row(page, `${VOLUME}/nodes`).click({ button: "right" })
  await expect(page.getByRole("menuitem", { name: "Colour" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /Star folder/ })).toHaveCount(0)
})

test("picking another mount opens it, and memory says why it cannot be opened", async ({
  page,
}) => {
  await openStorage(page)
  await mounts(page).getByRole("button").filter({ hasText: "/files" }).click()
  await expect(row(page, `${BIND}/invoices.csv`)).toBeVisible()
  await expect(mounts(page).locator("[aria-current=location]")).toContainText("/files")

  const memory = mounts(page).getByRole("button").filter({ hasText: "/tmp" })
  await expect(memory).toHaveAttribute("aria-disabled", "true")
  await memory.hover()
  await expect(page.getByRole("tooltip")).toContainText("nothing on this server's disk")
  await memory.click({ force: true })
  await expect(row(page, `${BIND}/invoices.csv`)).toBeVisible()
})

test("the manager cannot go above the mount", async ({ page }) => {
  await openStorage(page)
  const up = page.getByRole("button", { name: "Go to parent folder" })
  await expect(up).toBeDisabled()
  await expect(page.getByRole("button", { name: "Parent folder", exact: true })).toHaveCount(0)

  await row(page, `${VOLUME}/nodes`).dblclick()
  await expect(row(page, `${VOLUME}/nodes/package.json`)).toBeVisible()
  await expect(up).toBeEnabled()
  await page.getByRole("button", { name: "Parent folder", exact: true }).click()
  await expect(row(page, `${VOLUME}/database.sqlite`)).toBeVisible()
  await expect(up).toBeDisabled()
  // Back walks the embed's own trail, not the browser's.
  await page.getByRole("button", { name: "Back to previous folder" }).click()
  await expect(row(page, `${VOLUME}/nodes/package.json`)).toBeVisible()
  expect(new URL(page.url()).searchParams.get("tab")).toBe("mounts")
  // Alt+↑ is the parent row's key, and stops at the mount the same way.
  await row(page, `${VOLUME}/nodes/package.json`).click()
  await page.keyboard.press("Alt+ArrowUp")
  await expect(row(page, `${VOLUME}/database.sqlite`)).toBeVisible()
  await expect(up).toBeDisabled()
  await page.keyboard.press("Alt+ArrowUp")
  await expect(row(page, `${VOLUME}/database.sqlite`)).toBeVisible()
  expect(new URL(page.url()).pathname).toMatch(/^\/docker\/containers\//)
})

test("a bind whose source is a link is the mount under both names", async ({ page }) => {
  await mockContainerStorage(page, { linkedBind: true })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(STORAGE)
  await row(page, `${VOLUME}/database.sqlite`).waitFor()
  await mounts(page).getByRole("button").filter({ hasText: "/files" }).click()
  // The server lists the folder the link leads to, under that folder's path.
  await expect(row(page, `${BIND_REAL}/invoices.csv`)).toBeVisible()
  const up = page.getByRole("button", { name: "Go to parent folder" })
  await expect(up).toBeDisabled()
  // A folder in it opens: it is the mount, though not under the name Docker was given.
  await row(page, `${BIND_REAL}/exports`).dblclick()
  await expect(page.getByText("This folder is empty")).toBeVisible()
  const strip = page.locator("[data-files-workspace] [data-slot=pane-header]").first()
  await expect(strip.getByRole("button", { name: "/files", exact: true })).toBeVisible()
  await expect(strip.getByRole("button", { name: "exports", exact: true })).toBeVisible()
  await expect(up).toBeEnabled()
  await page.getByRole("button", { name: "Parent folder", exact: true }).click()
  await expect(row(page, `${BIND_REAL}/invoices.csv`)).toBeVisible()
  await expect(up).toBeDisabled()
  // Back at its top under the other name, the details pane calls it what the
  // crumbs do, not by the last folder of the path the link leads to.
  await page.getByRole("button", { name: "Show the details" }).click()
  const details = page.locator("[data-files-inspector]").getByRole("heading", { level: 2 })
  await expect(details).toHaveText("/files")
})

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`a link's row is every other row's height, where it leads on its line, at ${width}px`, async ({
    page,
  }) => {
    await mockContainerStorage(page)
    await page.setViewportSize({ width, height })
    await page.goto(STORAGE)
    await row(page, `${VOLUME}/database.sqlite`).waitFor()
    await page.evaluate(() => document.fonts.ready)
    await risen(page)
    const link = row(page, `${VOLUME}/backups`)
    await expect(link.locator("[data-link-target]")).toHaveText("→ /srv/backups")
    const [name, target] = await Promise.all([
      link.locator("[data-file-name]").boundingBox(),
      link.locator("[data-link-target]").boundingBox(),
    ])
    // After the name, on the same line, rather than a second line under it.
    expect(target!.x).toBeGreaterThanOrEqual(name!.x + name!.width)
    expect(Math.abs(target!.y + target!.height / 2 - (name!.y + name!.height / 2))).toBeLessThan(2)
    const heights = await rowHeights(page.locator("[data-file-listing] tr[data-entry-path]"))
    expect(heights.length).toBeGreaterThan(5)
    expect(new Set(heights).size, `row heights ${heights.join(", ")}`).toBe(1)
  })
}

test("a link that leads out of the mount is not followed", async ({ page }) => {
  const { calls } = await openStorage(page)
  // Out by an absolute path, which the server would read on its own disk.
  await row(page, `${VOLUME}/backups`).dblclick()
  await expect(page.getByText("backups leads out of /home/node/.n8n")).toBeVisible()
  await expect(row(page, `${VOLUME}/database.sqlite`)).toBeVisible()
  // A file out by a relative one is neither viewed nor edited.
  await row(page, `${VOLUME}/token`).dblclick()
  await expect(page.getByText("token leads out of /home/node/.n8n")).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  // Nor does a link that leads out take a drop.
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.items.add(new File(["x"], "dropped.txt", { type: "text/plain" }))
    return data
  })
  const backups = row(page, `${VOLUME}/backups`)
  await backups.dispatchEvent("dragenter", { dataTransfer: transfer })
  await backups.dispatchEvent("dragover", { dataTransfer: transfer })
  await backups.dispatchEvent("drop", { dataTransfer: transfer })
  await expect(page.getByText("backups leads out of /home/node/.n8n").first()).toBeVisible()
  expect(calls.filter((c) => c.path === "/files/upload")).toHaveLength(0)

  // A link to a folder beside it in the volume opens as that folder.
  await row(page, `${VOLUME}/current`).dblclick()
  await expect(row(page, `${VOLUME}/nodes/package.json`)).toBeVisible()
  await page.getByRole("button", { name: "Back to previous folder" }).click()
  // One that reads as inside but the server lists elsewhere is stepped back
  // from, as a refused link is: nothing of there is drawn, and no New, Upload
  // or paste is left standing in a folder out there.
  await row(page, `${VOLUME}/cache`).dblclick()
  await expect(page.getByText("cache leads out of /home/node/.n8n")).toBeVisible()
  await expect(page.getByText(`On this server it leads to ${OUTSIDE}.`)).toBeVisible()
  await expect(row(page, `${VOLUME}/database.sqlite`)).toBeVisible()
  await expect(row(page, `${OUTSIDE}/outside.txt`)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Forward to next folder" })).toBeDisabled()
})

test("nothing is read through a link that leads out: a link to one, a picture, a search's hit", async ({
  page,
}) => {
  await openStorage(page, 1680)
  const read: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (/\/api\/v1\/files\/(read|raw|thumbnail|preview|download)$/.test(url.pathname))
      read.push(url.searchParams.get("path") ?? "")
  })
  await row(page, `${VOLUME}/nodes`).dblclick()
  await expect(row(page, `${VOLUME}/nodes/package.json`)).toBeVisible()
  // A link to a link that leads out: its own target, `../backups`, reads as inside.
  await row(page, `${VOLUME}/nodes/hop`).dblclick()
  await expect(page.getByText("hop leads out of /home/node/.n8n")).toBeVisible()
  await expect(row(page, `${VOLUME}/nodes/package.json`)).toBeVisible()

  // A picture out of the volume is drawn as a link, and its details read nothing there.
  const shot = row(page, `${VOLUME}/nodes/shot.png`)
  await shot.click()
  const inspector = page.locator("[data-files-inspector]")
  await expect(inspector.getByText("Leads out of /home/node/.n8n")).toBeVisible()
  await expect(inspector.getByText("/srv/shots/shot.png")).toBeVisible()
  await expect(shot.getByRole("link", { name: "Download" })).toHaveCount(0)
  await expect(
    row(page, `${VOLUME}/nodes/package.json`).getByRole("link", { name: "Download" }),
  ).toHaveCount(1)
  // Its menu acts on the link alone.
  await shot.click({ button: "right" })
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeVisible()
  for (const name of ["Download", "View", "Open in editor", "Edit image…"]) {
    await expect(menu.getByRole("menuitem", { name, exact: true })).toHaveCount(0)
  }
  await page.keyboard.press("Escape")
  await expect(menu).toHaveCount(0)

  // A search's hit in another folder is asked about before it opens.
  await page.getByRole("button", { name: "Parent folder", exact: true }).click()
  await expect(row(page, `${VOLUME}/database.sqlite`)).toBeVisible()
  await page.getByRole("button", { name: /^Find files\b/ }).click()
  await page.getByRole("combobox", { name: "Find by name" }).fill("shot")
  await page.getByRole("option").filter({ hasText: "shot.png" }).click()
  await expect(page.getByText("shot.png leads out of /home/node/.n8n")).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  expect(read.filter((path) => /\/(hop|shot\.png)$/.test(path))).toEqual([])
})

test("a rendered file's pictures and links stay in the mount", async ({ page }) => {
  await openStorage(page, 1680)
  const raw: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname.endsWith("/api/v1/files/raw")) raw.push(url.searchParams.get("path") ?? "")
  })
  await row(page, `${VOLUME}/nodes`).dblclick()
  await row(page, `${VOLUME}/nodes/readme.md`).click()
  const inspector = page.locator("[data-files-inspector]")
  // The picture beside it in the volume is drawn; those out of it are named.
  await expect(inspector.getByRole("img", { name: "logo" })).toBeVisible()
  await expect(inspector.getByText("[Picture /srv/shots/shot.png not shown: shot]")).toBeVisible()
  await expect(
    inspector.getByText("[Picture ../../../../etc/os.png not shown: above]"),
  ).toBeVisible()
  // A link out of it says so rather than reading this server's folder; its
  // address is the Files page's, which follows it there.
  const out = inspector.getByRole("link", { name: "the backups" })
  await expect(out).toHaveAttribute("href", /^\/files\?/)
  await out.click()
  await expect(page.getByText("backups leads out of /home/node/.n8n")).toBeVisible()
  await expect(row(page, `${VOLUME}/nodes/package.json`)).toBeVisible()
  // Inside by its words, but through a link the server follows out: the
  // server's stat says where it is, so it is named and not fetched, and its
  // link says it leads out.
  await expect(inspector.getByText("[Picture hop/pic.png not shown: hopped]")).toBeVisible()
  await inspector.getByRole("link", { name: "the hopped notes" }).click()
  await expect(page.getByText("notes.txt leads out of /home/node/.n8n")).toBeVisible()
  expect([...new Set(raw)]).toEqual([`${VOLUME}/logo.png`])
})

test("a rendered file's many pictures are asked about a few at a time, each once", async ({
  page,
}) => {
  await mockContainerStorage(page, { gallery: 40 })
  // Each picture's stat answered after a moment, so how many wait together shows.
  const asked: string[] = []
  let waiting = 0
  let most = 0
  await page.route("**/api/v1/files/stat**", async (route) => {
    const path = new URL(route.request().url()).searchParams.get("path") ?? ""
    if (!path.startsWith(`${VOLUME}/binaryData/p`)) return route.fallback()
    asked.push(path)
    most = Math.max(most, ++waiting)
    await new Promise((resolve) => setTimeout(resolve, 40))
    waiting--
    return route.fallback()
  })
  await page.setViewportSize({ width: 1680, height: 900 })
  await page.goto(STORAGE)
  await row(page, `${VOLUME}/binaryData`).dblclick()
  await row(page, `${VOLUME}/binaryData/gallery.md`).click()
  const inspector = page.locator("[data-files-inspector]")
  // Every one is drawn, once the server has said it stays in.
  await expect(inspector.locator("img[src*='/files/raw']")).toHaveCount(40)
  await expect(inspector.locator("[data-picture-pending]")).toHaveCount(0)
  // Forty pictures are not forty requests at once, and none is asked twice.
  expect(asked).toHaveLength(40)
  expect(new Set(asked).size).toBe(40)
  expect(most).toBeLessThanOrEqual(4)
})

test("a device bound in is not opened as a file", async ({ page }) => {
  await mockContainerStorage(page, { deviceBind: true })
  const read: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname.endsWith("/files/read")) read.push(url.searchParams.get("path") ?? "")
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(STORAGE)
  await row(page, `${VOLUME}/database.sqlite`).waitFor()
  const device = mounts(page).getByRole("button").filter({ hasText: "/files" })
  await expect(device).toHaveAttribute("aria-disabled", "true")
  await device.hover()
  await expect(page.getByRole("tooltip")).toContainText("A device, a pipe or a socket")
  await device.click({ force: true })
  await expect(page.getByRole("dialog")).toHaveCount(0)
  expect(read).toEqual([])
})

test("a read-only mount says so over its rows, where this server still writes", async ({
  page,
}) => {
  await mockContainerStorage(page, {
    mounts: (all) =>
      all.map((mount) =>
        mount.destination === "/files" ? { ...mount, rw: false, mode: "ro" } : mount,
      ),
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(STORAGE)
  await row(page, `${VOLUME}/database.sqlite`).waitFor()
  await expect(page.getByText("Read-only inside the container")).toHaveCount(0)
  const bind = mounts(page).getByRole("button").filter({ hasText: "/files" })
  await expect(bind).toContainText("read-only")
  await bind.click()
  await expect(row(page, `${BIND}/invoices.csv`)).toBeVisible()
  await expect(page.getByText("Read-only inside the container")).toBeVisible()
  await expect(page.getByRole("button", { name: "New", exact: true })).toBeVisible()
})

test("a bound file that is a link, as /etc/localtime is, opens as a file", async ({ page }) => {
  await openStorage(page)
  await mounts(page).getByRole("button").filter({ hasText: "/etc/localtime" }).click()
  await expect(page.getByRole("dialog")).toContainText("localtime")
  // The listing behind it is the volume's still, not a folder that failed to list.
  await expect(row(page, `${VOLUME}/database.sqlite`)).toBeAttached()
})

test("the tab opens nothing until it has read its mounts, then the first folder", async ({
  page,
}) => {
  await mockContainerStorage(page)
  // The mounts' sources are asked of the server and held; what is not kept is answered.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/files/stat**", async (route) => {
    await held
    await route.fallback()
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(STORAGE)
  await expect(mounts(page).getByRole("button").filter({ hasText: "Not kept" })).toBeVisible()
  // Not kept is listed, and not opened for the moment before a mount is.
  await expect(page.getByRole("table", { name: "Paths not kept" })).toHaveCount(0)
  release()
  await expect(row(page, `${VOLUME}/database.sqlite`)).toBeVisible()
  await expect(page.getByRole("table", { name: "Paths not kept" })).toHaveCount(0)
})

test("with only a file to open, the tab says to pick it", async ({ page }) => {
  await mockContainerStorage(page, {
    mounts: (all) => all.filter((m) => m.destination === "/etc/localtime" || m.type === "tmpfs"),
    changes: [],
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(STORAGE)
  await expect(page.getByText("Pick a mount to open it.")).toBeVisible()
  await expect(page.getByText("Nothing here can be opened on this server.")).toHaveCount(0)
  await mounts(page).getByRole("button").filter({ hasText: "/etc/localtime" }).click()
  await expect(page.getByRole("dialog")).toContainText("localtime")
})

test("with nothing it can open, the tab says so", async ({ page }) => {
  await mockContainerStorage(page, {
    mounts: (all) => all.filter((m) => m.type === "tmpfs"),
    changes: [],
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(STORAGE)
  await expect(page.getByText("Nothing here can be opened on this server.")).toBeVisible()
})

test("a file dropped from the desktop uploads into the open folder", async ({ page }) => {
  const { calls } = await openStorage(page)
  const listing = page.locator("[data-file-listing]")
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.items.add(new File(["from desktop"], "restore.json", { type: "application/json" }))
    return data
  })
  await listing.dispatchEvent("dragenter", { dataTransfer: transfer })
  // Said as the container names the folder.
  await expect(page.getByText("Drop to upload to /home/node/.n8n")).toBeVisible()
  await listing.dispatchEvent("drop", { dataTransfer: transfer })
  await expect
    .poll(() => calls.find((c) => c.path === "/files/upload")?.query.get("path"))
    .toBe(VOLUME)
})

test("delete sends to the Trash, and Undo brings it back", async ({ page }) => {
  const { calls } = await openStorage(page)
  await row(page, `${VOLUME}/n8nEventLog.log`).locator("[data-file-name]").click()
  await page.keyboard.press("Delete")
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: "Move to Trash" }).click()
  await expect(row(page, `${VOLUME}/n8nEventLog.log`)).toHaveCount(0)
  expect(calls.find((c) => c.path === "/files/delete")!.query.get("path")).toBe(
    `${VOLUME}/n8nEventLog.log`,
  )
  await page.getByRole("button", { name: "Undo" }).click()
  await expect(row(page, `${VOLUME}/n8nEventLog.log`)).toBeVisible()
  expect(calls.filter((c) => c.path === "/files/trash/restore")).toHaveLength(1)
})

test("rename moves the entry to its new name in the same folder", async ({ page }) => {
  const { calls } = await openStorage(page)
  await row(page, `${VOLUME}/config`).click({ button: "right" })
  await page.getByRole("menuitem", { name: /^Rename/ }).click()
  const field = page.getByRole("dialog").getByRole("textbox")
  await field.fill("config.json")
  await page.getByRole("dialog").getByRole("button", { name: "Rename" }).click()
  await expect(row(page, `${VOLUME}/config.json`)).toBeVisible()
  expect(calls.find((c) => c.path === "/files/move")!.body).toEqual({
    from: `${VOLUME}/config`,
    to: `${VOLUME}/config.json`,
  })
})

test("a text file opens in the editor and a picture in the viewer", async ({ page }) => {
  await openStorage(page)
  await row(page, `${VOLUME}/notes.md`).dblclick()
  const editor = page.getByRole("dialog")
  await expect(editor).toContainText("notes.md")
  // Read from the volume: its size is the file's, not an empty buffer's.
  await expect(editor).toContainText("43 B")
  await editor.getByRole("button", { name: "Close", exact: true }).click()
  await expect(editor).toHaveCount(0)

  await row(page, `${VOLUME}/logo.png`).dblclick()
  const viewer = page.getByRole("dialog")
  await expect(viewer.locator("img").first()).toBeVisible()
})

test("what the container wrote with nothing keeping it is a place of its own", async ({ page }) => {
  await openStorage(page)
  const notKept = mounts(page).getByRole("button").filter({ hasText: "Not kept" })
  await expect(notKept).toContainText("1 path")
  await notKept.click()
  const table = page.getByRole("table", { name: "Paths not kept" })
  await expect(table.getByRole("row").filter({ hasText: "/home/node/.cache/n8n" })).toBeVisible()
  await table.getByRole("button", { name: "Plan" }).click()
  const plan = page.getByRole("dialog")
  await expect(plan).toContainText("Move /home/node/.cache/n8n to a volume")
  await expect(plan).toContainText("docker volume create automations_n8n_cache")
})

test("a mount point docker diff lists as written is kept by its mount", async ({ page }) => {
  // As a real daemon lists them: each mount point added, the folder Docker made
  // to hold an anonymous volume's, and the one path n8n wrote where nothing is.
  const { measured } = await mockContainerStorage(page, {
    mounts: (all) => [
      ...all,
      {
        type: "volume",
        name: "3f9c0a7d",
        source: "/var/lib/docker/volumes/3f9c0a7d/_data",
        destination: "/data/anon",
        mode: "",
        rw: true,
      },
    ],
    tmpfs: ["/scratch"],
    changes: [
      { path: "/home/node/.n8n", kind: "added" },
      { path: "/files", kind: "added" },
      { path: "/scratch", kind: "added" },
      { path: "/data", kind: "added" },
      { path: "/data/anon", kind: "added" },
      { path: "/home/node/.cache", kind: "added" },
      { path: "/home/node/.cache/n8n", kind: "added" },
    ],
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(STORAGE)
  // The --tmpfs is a mount like the --mount one: listed, as memory, not opened.
  await expect(mounts(page).getByRole("listitem").filter({ hasText: "/scratch" })).toContainText(
    "Memory",
  )
  await expect(page.getByRole("tab", { name: /^Storage/ })).toContainText("6")
  const notKept = mounts(page).getByRole("button").filter({ hasText: "Not kept" })
  await expect(notKept).toContainText("1 path")
  await notKept.click()
  const table = page.getByRole("table", { name: "Paths not kept" })
  // One row, so one Plan: none offers to move a volume onto a volume.
  const rows = table.locator("tbody tr")
  await expect(rows).toHaveCount(1)
  await expect(rows.first().getByRole("cell").first()).toHaveText("/home/node/.cache")
  await page.getByRole("button", { name: "Measure" }).click()
  await expect.poll(() => measured.at(-1)?.getAll("path")).toEqual(["/home/node/.cache"])
})

test("with nothing written but its mount points, there is no Not kept", async ({ page }) => {
  await mockContainerStorage(page, {
    changes: [
      { path: "/home/node/.n8n", kind: "added" },
      { path: "/files", kind: "added" },
      { path: "/tmp", kind: "added" },
    ],
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(STORAGE)
  await expect(row(page, `${VOLUME}/database.sqlite`)).toBeVisible()
  await expect(mounts(page).getByRole("button").filter({ hasText: "Not kept" })).toHaveCount(0)
})

test("Measure sizes the very paths that are not kept", async ({ page }) => {
  const { measured } = await openStorage(page)
  await mounts(page).getByRole("button").filter({ hasText: "Not kept" }).click()
  const table = page.getByRole("table", { name: "Paths not kept" })
  const cache = table.getByRole("row").filter({ hasText: "/home/node/.cache/n8n" })
  await expect(cache).toBeVisible()
  await page.getByRole("button", { name: "Measure" }).click()
  await expect(cache).toContainText("12")
  expect(measured.at(-1)?.getAll("path")).toEqual(["/home/node/.cache/n8n"])
})

test("Measure sizes a long list in groups that each fit an address", async ({ page }) => {
  const written = Array.from({ length: 160 }, (_, i) => ({
    path: `/srv/app/uploads/2026/customer-${i}/attachments.bin`,
    kind: "added",
  }))
  const { measured } = await mockContainerStorage(page, { changes: written })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(STORAGE)
  await mounts(page).getByRole("button").filter({ hasText: "Not kept" }).click()
  await page.getByRole("button", { name: "Measure" }).click()
  const table = page.getByRole("table", { name: "Paths not kept" })
  const last = table.getByRole("row").filter({ hasText: "customer-159/" })
  await expect(last).toContainText("12")
  expect(measured.length).toBeGreaterThan(1)
  const sent = measured.flatMap((query) => query.getAll("path"))
  expect(sent.toSorted()).toEqual(written.map((w) => w.path).toSorted())
  for (const query of measured) expect(query.toString().length).toBeLessThan(4000)
})

test("a plan the server will not write says why, in the dialog", async ({ page }) => {
  await openStorage(page)
  // A file: a volume is mounted over a folder, so there is no plan to give.
  const why = "/home/node/.cache/n8n is a file, and a volume is mounted over a folder"
  await page.route("**/api/v1/docker/containers/*/migration-plan**", (route) =>
    route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "bad_request", message: why } }),
    }),
  )
  await mounts(page).getByRole("button").filter({ hasText: "Not kept" }).click()
  const table = page.getByRole("table", { name: "Paths not kept" })
  await table
    .getByRole("row")
    .filter({ hasText: "/home/node/.cache/n8n" })
    .getByRole("button", { name: "Plan" })
    .click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText(why)
  await expect(dialog.getByRole("button", { name: "Copy the commands" })).toHaveCount(0)
})

test("a container with nothing mounted says what that costs in one sentence", async ({ page }) => {
  await mockContainerStorage(page)
  await page.goto(`/docker/containers/${STANDALONE}?tab=mounts`)
  await expect(
    page.getByText("Nothing is mounted: everything it writes is lost when it is replaced."),
  ).toBeVisible()
  await expect(page.getByRole("navigation", { name: "Mounts" })).toHaveCount(0)
})

test("on a phone the tab is one pane at a time with the bar at its foot", async ({ page }) => {
  await mockContainerStorage(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(STORAGE)
  await row(page, `${VOLUME}/database.sqlite`).waitFor()
  const bar = page.getByRole("navigation", { name: "Storage" })
  await expect(bar.getByRole("button", { name: "Mounts" })).toBeVisible()
  await expect(bar.getByRole("button", { name: "Folder" })).toBeVisible()
  await expect(bar.getByRole("button", { name: "Details" })).toBeVisible()
  await expect(mounts(page)).toBeHidden()

  await bar.getByRole("button", { name: "Mounts" }).click()
  await expect(mounts(page)).toBeVisible()
  await expect(row(page, `${VOLUME}/database.sqlite`)).toBeHidden()
  await mounts(page).getByRole("button").filter({ hasText: "/files" }).click()
  await expect(row(page, `${BIND}/invoices.csv`)).toBeVisible()
  await expect(mounts(page)).toBeHidden()
  // Not kept is a pane of its own, named for what it is.
  await bar.getByRole("button", { name: "Mounts" }).click()
  await mounts(page).getByRole("button").filter({ hasText: "Not kept" }).click()
  await expect(bar.getByRole("button", { name: "Not kept" })).toBeVisible()
  await expect(page.getByRole("table", { name: "Paths not kept" })).toBeVisible()
})

test.describe("Mounted file details on a touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test("showing the source stays clear of Open in editor", async ({ page }) => {
    await mockContainerStorage(page)
    await page.goto(STORAGE)
    await row(page, `${VOLUME}/notes.md`).getByRole("checkbox").tap()
    const bar = page.getByRole("navigation", { name: "Storage" })
    await bar.getByRole("button", { name: "Details" }).tap()
    const inspector = page.locator("[data-files-inspector]")
    const toggle = inspector.getByRole("button", { name: "Show the source" })
    const edit = inspector.getByRole("button", { name: "Open in editor", exact: true })
    await toggle.scrollIntoViewIfNeeded()
    await expectPressBox(toggle)
    await expectPressBox(edit)
    await toggle.tap()
    await expect(inspector.getByRole("button", { name: "Show it rendered" })).toBeVisible()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await edit.tap()
    await expect(page.getByRole("dialog")).toContainText("notes.md")
  })
})

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`nothing scrolls sideways at ${width}px`, async ({ page }) => {
    await mockContainerStorage(page)
    await page.setViewportSize({ width, height })
    await page.goto(STORAGE)
    await row(page, `${VOLUME}/database.sqlite`).waitFor()
    const wide = await page.evaluate(() => {
      const root = document.scrollingElement!
      return root.scrollWidth - root.clientWidth
    })
    expect(wide).toBeLessThanOrEqual(0)
  })
}

test("the embed leaves the Files page's address and remembered folder alone", async ({ page }) => {
  await openStorage(page)
  await row(page, `${VOLUME}/nodes`).dblclick()
  await expect(row(page, `${VOLUME}/nodes/package.json`)).toBeVisible()
  await mounts(page).getByRole("button").filter({ hasText: "/files" }).click()
  await expect(row(page, `${BIND}/invoices.csv`)).toBeVisible()

  const url = new URL(page.url())
  expect(url.pathname).toBe(`/docker/containers/${N8N}`)
  expect(url.searchParams.get("tab")).toBe("mounts")
  expect(url.searchParams.get("path")).toBeNull()
  const keys = await page.evaluate(() => {
    const all: string[] = []
    for (const area of [sessionStorage, localStorage]) {
      for (let i = 0; i < area.length; i++) {
        const key = area.key(i)!
        all.push(key, area.getItem(key) ?? "")
      }
    }
    return all.join("\n")
  })
  for (const own of ["files.path", "files.history", "files.visits", "files.recent"]) {
    expect(keys).not.toContain(own)
  }
  // "Open in Files" is the way out, at the folder open.
  await page.getByRole("button", { name: "Open in Files" }).click()
  await expect(page).toHaveURL(new RegExp(`/files\\?path=${encodeURIComponent(BIND)}`))
})

// Screenshots for review, only when asked for: JD_STORAGE_SHOTS=<folder>.
const shots = process.env.JD_STORAGE_SHOTS
for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`screenshots of the Storage tab at ${width}px`, async ({ page }) => {
    test.skip(!shots, "screenshots only when JD_STORAGE_SHOTS names a folder")
    await mockContainerStorage(page)
    await page.setViewportSize({ width, height })
    await page.goto(STORAGE)
    await row(page, `${VOLUME}/database.sqlite`).waitFor()
    const at = (name: string) => `${shots}/${name}-${width}.png`
    if (width >= 1024) await row(page, `${VOLUME}/notes.md`).locator("[data-file-name]").click()
    await page.screenshot({ path: at("storage-volume") })
    const bar = page.getByRole("navigation", { name: "Storage" })
    if (width < 1024) {
      await bar.getByRole("button", { name: "Mounts" }).click()
      await page.screenshot({ path: at("storage-mounts") })
    }
    await mounts(page).getByRole("button").filter({ hasText: "Not kept" }).click()
    await page.getByRole("table", { name: "Paths not kept" }).waitFor()
    await page.screenshot({ path: at("storage-not-kept") })
    await page.getByRole("button", { name: "Plan" }).click()
    await page.getByRole("dialog").getByText("docker volume create").waitFor()
    await page.screenshot({ path: at("storage-plan") })
    await page.keyboard.press("Escape")
    await page.goto(`/docker/containers/${STANDALONE}?tab=mounts`)
    await page.getByText("Nothing is mounted").waitFor()
    await page.screenshot({ path: at("storage-nothing-mounted") })
  })
}

test("closing a single-file editor returns the keyboard to its phone mount", async ({ page }) => {
  await openStorage(page, 390)
  await page.locator("[data-slot=pane-bar]").getByRole("button", { name: "Mounts" }).click()
  const file = mounts(page).getByRole("button").filter({ hasText: "/etc/localtime" })
  await file.click()
  const editor = page.getByRole("dialog")
  await expect(editor).toContainText("localtime")
  await editor.getByRole("button", { name: "Close", exact: true }).click()
  await expect(file).toBeFocused()
  await expect(file).toBeInViewport()
})

for (const touch of [false, true]) {
  test.describe(`Storage links on ${touch ? "a phone" : "desktop"}`, () => {
    test.use({
      viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      hasTouch: touch,
      isMobile: touch,
    })

    test("the selected mount owns the folder and active file", async ({ page }) => {
      await mockContainerStorage(page)
      const listed = new Set<string | null>()
      page.on("request", (request) => {
        const url = new URL(request.url())
        if (url.pathname === "/api/v1/files/list") listed.add(url.searchParams.get("path"))
      })
      const root = VOLUME
      const file = `${root}/notes.md`
      const item = row(page, file)
      const folder = `${root}/nodes`
      // Check requests as well as the final view so a fallback cannot hide a wrong first read.
      const other = BIND
      const address = (path: string, child: string) =>
        `${STORAGE}&${new URLSearchParams({ path, entry: child })}`
      for (const target of [
        address(other, `${other}/invoices.csv`),
        address(folder, `${folder}/package.json`),
      ]) {
        listed.clear()
        await page.goto(target)
        await expect(item).toBeVisible()
        await expect(page).toHaveURL(target)
        expect([...listed]).toEqual([root])
      }

      // A real child of the current root must still wait for an explicit choice.
      const here = address(root, file)
      listed.clear()
      await page.goto(here)
      await expect(item).toHaveAttribute("tabindex", "-1")
      await expect(page).toHaveURL(here)
      expect([...listed]).toEqual([root])
      const name = item.locator("[data-file-name]")
      const open = row(page, folder).locator("[data-file-name]")
      // The list still moves after a reload, as the blocks over it land, and a
      // finger that comes down meanwhile is on the row beside the one meant.
      await stillFrame(page)
      // The page also holds the place it was left at for two seconds, or until
      // the reader's own press (`workspace.tsx`). Playwright scrolls a row into
      // sight before it presses, so the page put the row back from under each
      // try, and two of the tries made a double tap.
      await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointerdown")))
      if (touch) await name.tap()
      else await name.click()
      await expect(item).toHaveAttribute("tabindex", "0")
      if (touch) {
        // Choosing a file brings its commands, so the list is waited for again;
        // and two taps this close in place and time are one double tap.
        await stillFrame(page)
        await page.waitForTimeout(DOUBLE_TAP_MS)
        await open.tap()
      } else await open.dblclick()
      await expect(row(page, `${folder}/package.json`)).toBeVisible()
      expect([...listed]).toEqual([root, folder])
      await expect(page).toHaveURL(here)
    })
  })
}
