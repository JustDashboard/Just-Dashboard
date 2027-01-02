import { expect, test, type Page } from "@playwright/test"
import type { MapItem } from "@/lib/types"
import { expectPressBox } from "./press-box"
import { busyMap, freshMap, keptLayout, mockServerMap, pinch } from "./server-map-fixture"

/**
 * The server map against a busy server — this dashboard, six deployments, two
 * stacks nobody deployed, PM2, native services, containers on their own and
 * what nothing claims — and against a server the dashboard was just
 * installed on.
 */

const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
const frame = (page: Page, system: string) => node(page, `frame:${system}`)
const rail = (page: Page) => page.getByRole("navigation", { name: "Systems" })
const inspector = (page: Page) => page.getByRole("complementary", { name: "Inspector" })
const railRow = (page: Page, system: string) => rail(page).locator(`[data-system="${system}"]`)

const daemon =
  "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?"
/** The busy server with a Docker that does not answer: what it would have listed is unread. */
const withoutDocker = {
  ...busyMap,
  kinds: busyMap.kinds.map((k) =>
    ["containers", "stacks", "volumes"].includes(k.key)
      ? { ...k, state: "unread", reason: daemon }
      : k,
  ),
} as typeof busyMap

async function open(page: Page, path = "/map", options?: Parameters<typeof mockServerMap>[1]) {
  await page.setViewportSize({ width: 1600, height: 1000 })
  const mock = await mockServerMap(page, options)
  await page.goto(path)
  await expect(page.locator(".react-flow__node").first()).toBeVisible()
  return mock
}

/** Where the canvas is and how far in: the transform React Flow puts on its viewport. */
const view = (page: Page) =>
  page.locator(".react-flow__viewport").evaluate((el) => {
    const m = new DOMMatrix(getComputedStyle(el).transform)
    return { x: m.e, y: m.f, zoom: m.a }
  })

/** Waits out a flight: the canvas has stopped moving. */
async function still(page: Page) {
  await expect
    .poll(async () => {
      const a = await view(page)
      // Fixed wait: stillness is the absence of movement over a span, which no event marks.
      await page.waitForTimeout(120)
      return JSON.stringify(a) === JSON.stringify(await view(page))
    })
    .toBe(true)
}

async function at(page: Page, id: string) {
  const box = await node(page, id).boundingBox()
  if (!box) throw new Error(`${id} is not drawn`)
  return box
}

test("every system is its own diagram, listed in the rail by what anchors it", async ({ page }) => {
  await open(page)
  const keys = page.locator("[data-slot=map-keys] [data-slot=key-hint]")
  await expect(keys).toHaveCount(6)
  await expect(keys.last()).toHaveText("ShiftLonger step")
  // Seventeen systems at once are a scatter of boxes: the page opens on one.
  await page.getByRole("button", { name: "All", exact: true }).click()
  await still(page)
  for (const [group, names] of [
    ["This dashboard", ["Just Dashboard"]],
    ["Deployments", ["billing", "blog", "api", "n8n", "shop", "docs"]],
    ["Compose stacks", ["data", "monitoring"]],
    ["Processes", ["scraper", "telegram-bot", "gitea"]],
    ["On their own", ["metabase", "uptime-kuma", "vaultwarden", "legacy"]],
    ["Not wired", ["Everything else"]],
  ] as const) {
    // A group's name labels its list. It is not a heading: the rail stands
    // before the page's own, and an h3 there broke the outline's order.
    const list = rail(page).getByRole("list", { name: group, exact: true })
    for (const name of names) await expect(list.getByRole("button", { name })).toBeVisible()
  }
  await expect(rail(page).getByRole("heading")).toHaveCount(0)
  for (const system of [
    "system:dashboard:self",
    "system:project:1",
    "system:stack:monitoring",
    "system:pm2:d1:0",
    "system:db:5",
    "system:unit:gitea.service",
    "system:container:c-kuma",
    "system:loose",
  ]) {
    await expect(frame(page, system)).toHaveCount(1)
  }
  await expect(node(page, "system:loose/volume:old-uploads")).toHaveCount(0)
})

test("a deployment's diagram runs from its domains through its containers to its data and backups", async ({
  page,
}) => {
  await open(page, "/map?system=system:project:1")
  const s = "system:project:1"
  const domain = await at(page, `${s}/domain:shop.example.com`)
  const project = await at(page, `${s}/project:1`)
  const web = await at(page, `${s}/container:c-shop-web`)
  const db = await at(page, `${s}/db:1`)
  const backup = await at(page, `${s}/backup:1`)
  expect(domain.x).toBeLessThan(project.x)
  expect(project.x).toBeLessThan(web.x)
  expect(web.x).toBeLessThan(db.x)
  expect(db.x).toBeLessThan(backup.x)
  // Its release runs as a stack: one frame round both containers.
  const stack = await at(page, `${s}/frame:stack:jd-shop`)
  expect(stack.y).toBeLessThan(web.y)
  expect(stack.y + stack.height).toBeGreaterThan(web.y + web.height)
  await expect(node(page, `${s}/frame:stack:jd-shop`)).toContainText("jd-shop")
  // What hangs under it: its checkout and its logs, and each domain's certificate.
  const source = node(page, `${s}/project:1~repo:/srv/shop`)
  await expect(source).toContainText("shop")
  expect((await at(page, `${s}/project:1~repo:/srv/shop`)).y).toBeGreaterThan(
    project.y + project.height,
  )
  await expect(node(page, `${s}/project:1~logs:project:1`)).toContainText("Logs")
  await expect(
    node(page, `${s}/domain:shop.example.com~cert:/etc/letsencrypt/live/shop`),
  ).toBeVisible()
  // Each shape is its own.
  await expect(node(page, `${s}/project:1`)).toHaveClass(/react-flow__node-hero/)
  await expect(node(page, `${s}/domain:shop.example.com`)).toHaveClass(/react-flow__node-entry/)
  await expect(node(page, `${s}/db:1`)).toHaveClass(/react-flow__node-datastore/)
  await expect(node(page, `${s}/volume:shop-pg-data`)).toHaveClass(/react-flow__node-volume/)
  await expect(node(page, `${s}/container:c-shop-web`)).toContainText("Web · container")
  await expect(node(page, `${s}/container:c-shop-worker`)).toContainText("Worker · container")
  // What the map leaves to its own pages is not on it.
  await expect(page.locator('.react-flow__node[data-id*="image:"]')).toHaveCount(0)
  await expect(page.locator('.react-flow__node[data-id*="key:"]')).toHaveCount(0)
})

test("this dashboard is drawn as a system: its tailnet, its address, its stack and its store", async ({
  page,
}) => {
  await open(page, "/map?system=system:dashboard:self")
  const s = "system:dashboard:self"
  const tailnet = await at(page, `${s}/vpn:tailscale`)
  const site = await at(page, `${s}/dashboard:site`)
  const hero = await at(page, `${s}/dashboard:self`)
  expect(tailnet.x).toBeLessThan(site.x)
  expect(site.x).toBeLessThan(hero.x)
  await expect(node(page, `${s}/frame:stack:just-dashboard`)).toBeVisible()
  await expect(node(page, `${s}/container:c-jd-caddy`)).toContainText("Proxy · container")
  await expect(node(page, `${s}/container:c-jd-frontend`)).toContainText("Web · container")
  await expect(node(page, `${s}/container:c-jd-backend`)).toContainText("API · container")
  await expect(node(page, `${s}/dashboard:store`)).toContainText("Dashboard store")
  await expect(node(page, `${s}/backup:3`)).toContainText("dashboard data")
})

test("choosing a box lights its wiring and the inspector names each line", async ({ page }) => {
  await open(page, "/map?system=system:project:1")
  const s = "system:project:1"
  await node(page, `${s}/db:1`).click()
  await expect(inspector(page).getByRole("heading", { name: "shop-db" })).toBeVisible()
  const wired = inspector(page).locator("section", { has: page.getByText("Wired to") })
  for (const [name, via] of [
    ["shop", "linked database"],
    ["jd-db-shop-postgres", "serves"],
    ["jd-db-shop-pgbouncer", "pools for"],
    ["shop nightly", "backed up by"],
  ]) {
    await expect(wired.getByRole("button", { name: new RegExp(`${name}.*${via}`) })).toBeVisible()
  }
  await expect(wired.locator("li > button > svg:last-child")).toHaveCount(0)
  await expect(inspector(page).getByRole("link", { name: "Open" })).toHaveAttribute(
    "href",
    "/databases/1",
  )
  // What it is not wired to steps back.
  await expect(node(page, `${s}/container:c-shop-web`).locator("> div")).toHaveClass(/opacity-35/)
  await expect(page.locator(".react-flow__edgelabel-renderer")).toContainText("backed up by")
  await page.keyboard.press("Escape")
  await expect(inspector(page).getByRole("heading", { name: "shop" })).toBeVisible()
})

test("what two systems both use is drawn in each, and the inspector flies between them", async ({
  page,
}) => {
  await open(page, "/map?system=system:project:2")
  await node(page, "system:project:2/db:3").click()
  const also = inspector(page).locator("section", { has: page.getByText("Also drawn in") })
  for (const name of [/^n8n/, /^billing/, /^data/]) {
    await expect(also.getByRole("button", { name })).toBeVisible()
  }
  await also.getByRole("button", { name: /^data/ }).click()
  await expect(railRow(page, "system:stack:data")).toHaveAttribute("aria-current", "true")
  await expect(inspector(page).getByRole("heading", { name: "data", exact: true })).toBeVisible()
})

test("the rail flies the canvas to a system", async ({ page }) => {
  await open(page)
  await railRow(page, "system:stack:monitoring").click()
  await expect(railRow(page, "system:stack:monitoring")).toHaveAttribute("aria-current", "true")
  await expect(node(page, "system:stack:monitoring/container:c-grafana")).toBeInViewport()
})

test("a box dragged stays where it was put, across a reload, until the map is tidied", async ({
  page,
}) => {
  const mock = await open(page, "/map?system=system:stack:monitoring")
  const id = "system:stack:monitoring/volume:prom-data"
  const from = await at(page, id)
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  for (let step = 1; step <= 8; step++) {
    await page.mouse.move(from.x + from.width / 2 + step * 10, from.y + from.height / 2 + step * 25)
  }
  await page.mouse.up()
  await expect.poll(() => mock.saved.puts).toBeGreaterThan(0)
  const saved = mock.saved.layout as { version: number; positions: Record<string, unknown> }
  expect(saved.version).toBe(2)
  expect(Object.keys(saved.positions)).toEqual([id])
  // Where it is against the box it hangs off, which nobody moved: the view
  // refits a system whose frame grew, so the screen is no measure.
  const anchor = "system:stack:monitoring/container:c-prom"
  const offset = async () => {
    const [a, b] = [await at(page, id), await at(page, anchor)]
    const zoom = await page
      .locator(".react-flow__viewport")
      .evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a)
    return Math.round((a.y - b.y) / zoom)
  }
  const before = await offset()
  expect(before).toBeGreaterThan(100)

  await page.reload()
  await expect(node(page, id)).toBeVisible()
  expect(Math.abs((await offset()) - before)).toBeLessThanOrEqual(2)

  await page.getByRole("button", { name: /Tidy up/ }).click()
  await expect
    .poll(() => Object.keys((mock.saved.layout as { positions: object }).positions))
    .toEqual([])
})

test("an arrangement the mind map saved is read as a fresh one", async ({ page }) => {
  await open(page, "/map", {
    layout: { version: 1, positions: { "container:c-api": { x: 4000, y: 4000 } }, minimap: false },
  })
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0)
  // Fresh, so it opens where a crowded server does: on the dashboard's own system.
  await expect(frame(page, "system:dashboard:self")).toBeVisible()
  await expect(node(page, "system:project:1/container:c-api")).toHaveCount(0)
})

test("the desk has the canvas and its panels, with no bar over them and no minimap", async ({
  page,
}) => {
  const mock = await open(page, "/map?system=system:stack:monitoring")
  for (const gone of ["Map options", "Show all"]) {
    await expect(page.getByRole("button", { name: gone })).toHaveCount(0)
  }
  await expect(page.getByRole("textbox", { name: /Find a system/ })).toHaveCount(0)
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0)
  await expect(rail(page).getByText("Systems", { exact: true })).toHaveCount(0)
  // The rail starts at the top of the frame, and the canvas under nothing.
  const pane = (await page.locator("[data-slot=pane]").boundingBox())!
  expect((await page.locator("[data-slot=server-map]").boundingBox())!.y - pane.y).toBeLessThan(2)
  // Nothing moved, nothing to tidy.
  await expect(page.getByRole("button", { name: /Tidy up/ })).toHaveCount(0)

  const canvas = page.locator("[data-slot=server-map]")
  await canvas.getByRole("button", { name: /Hide the inspector/ }).click()
  await expect(inspector(page)).toHaveCount(0)
  await canvas.getByRole("button", { name: /Show the inspector/ }).click()
  await expect(inspector(page)).toBeVisible()
  await expect(canvas.getByRole("button", { name: "Full screen" })).toBeVisible()
  expect(mock.saved.puts).toBe(0)
})

test("enlarged map fits the editable frame clear of both columns", async ({ page }) => {
  await open(page, "/map?system=system:project:1")
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addStyleTag({ content: "html{font-size:200% !important}" })
  const canvas = page.locator("[data-slot=server-map]")
  const bar = page.getByRole("navigation", { name: "Map panes" })
  await expect(bar).toBeVisible()
  await expect(rail(page)).toHaveCount(0)
  await expect(inspector(page)).toHaveCount(0)
  const fold = canvas.getByRole("button", { name: "Fold shop", exact: true })
  const more = canvas.getByRole("button", { name: "More actions for shop", exact: true })
  await canvas.getByRole("button", { name: "Fit", exact: true }).click()
  await still(page)
  for (const button of [fold, more]) await expectPressBox(button, 24)
  await more.click()
  await expect(page.getByRole("menuitem", { name: "Fold", exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await canvas.getByRole("button", { name: "Zoom out", exact: true }).click()
  await still(page)
  const before = await view(page)
  await bar.getByRole("button", { name: "Inspector" }).click()
  const actions = inspector(page).getByRole("button", { name: "Frame actions for shop" })
  await expectPressBox(actions, 24)
  await expect(inspector(page).getByRole("button", { name: /^Move .+ right$/ })).toBeVisible()
  await page.goBack()
  await expect(inspector(page)).toHaveCount(0)
  expect(await view(page)).toEqual(before)
  await expectPressBox(fold, 24)
  await expectPressBox(more, 24)
  await fold.click()
  await expect(canvas.getByRole("button", { name: "Unfold shop", exact: true })).toBeVisible()
})

test.describe("on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  async function openPhone(page: Page, path = "/map") {
    const mock = await mockServerMap(page)
    await page.goto(path)
    await expect(page.locator(".react-flow__node").first()).toBeVisible()
    await still(page)
    return mock
  }

  test("it opens on the map, edge to edge, with the systems and the inspector on a bar", async ({
    page,
  }) => {
    await openPhone(page)
    // The rail and the inspector are panes of their own, not columns beside
    // the canvas: none is drawn until its stop is pressed.
    await expect(rail(page)).toHaveCount(0)
    await expect(inspector(page)).toHaveCount(0)
    const bar = page.getByRole("navigation", { name: "Map panes" })
    await expect(bar.getByRole("button")).toHaveText(["Systems", "Map", "Inspector"])
    await expect(bar.getByRole("button", { name: "Map" })).toHaveAttribute("aria-current", "page")
    await expect(page.locator(".react-flow__minimap")).toHaveCount(0)
    for (const gone of [/inspector/, "Full screen", "Zoom in", "All"]) {
      await expect(page.getByRole("button", { name: gone, exact: true })).toHaveCount(0)
    }
    await expectPressBox(page.getByRole("button", { name: "Fit system" }))
    await expect(page.getByRole("link", { name: /^Open/ })).toHaveCount(0)
    const canvas = (await page.locator("[data-slot=server-map]").boundingBox())!
    expect(canvas.x).toBe(0)
    expect(canvas.width).toBe(390)
    // The first system from its head, at the top rather than centred under a
    // gap, and at a size its names are read at: across the phone's width it
    // was a fifth of its size.
    const first = await at(page, "frame:system:dashboard:self")
    expect(first.y - canvas.y).toBeLessThan(16)
    expect(first.x).toBeGreaterThanOrEqual(0)
    expect(first.x).toBeLessThan(16)
    expect((await view(page)).zoom).toBeGreaterThanOrEqual(0.5)
  })

  test("at 200% text the names and states stay in their boxes through a pinch", async ({
    page,
    browserName,
  }) => {
    await page.setViewportSize({ width: 320, height: 770 })
    await page.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () => {
        document.documentElement.style.fontSize = "200%"
      })
    })
    await openPhone(page)
    await expect(page.locator("html")).toHaveCSS("font-size", "32px")
    const id = "system:dashboard:self/vpn:tailscale"
    const entry = node(page, id)
    const read = async () => {
      const box = await at(page, id)
      let bottom = box.y
      for (const word of ["Private network", "Tailscale", "connected"]) {
        const label = entry.getByText(word, { exact: true })
        const line = (await label.boundingBox())!
        expect(line.y, word).toBeGreaterThanOrEqual(bottom - 1)
        expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), word).toBe(true)
        bottom = line.y + line.height
      }
      expect(bottom).toBeLessThanOrEqual(box.y + box.height + 1)
    }
    await read()
    await pinch(page, entry, browserName)
    await still(page)
    await read()
    await entry.tap()
    await expect(page.getByRole("link", { name: "Open Tailscale" })).toHaveAttribute(
      "href",
      "/network/vpn",
    )
  })

  test("the bar reaches the systems and the inspector, each the whole pane", async ({ page }) => {
    await openPhone(page)
    const bar = page.getByRole("navigation", { name: "Map panes" })
    await bar.getByRole("button", { name: "Systems" }).click()
    await expect(rail(page)).toBeVisible()
    const pane = (await page.locator("[data-pane=systems]").boundingBox())!
    expect([pane.x, pane.width]).toEqual([0, 390])
    // A system picked from the list is shown on the canvas.
    await railRow(page, "system:project:1").click()
    await expect(bar.getByRole("button", { name: "Map" })).toHaveAttribute("aria-current", "page")
    await expect(rail(page)).toHaveCount(0)
    await bar.getByRole("button", { name: "Inspector" }).click()
    await expect(inspector(page)).toBeVisible()
    await expect(page.locator("[data-slot=server-map]")).toBeAttached()
  })

  test("a system asked for by its address is still drawn whole, across the phone", async ({
    page,
  }) => {
    await openPhone(page, "/map?system=system:project:1")
    const asked = await at(page, "frame:system:project:1")
    expect(asked.x).toBeGreaterThanOrEqual(0)
    expect(asked.x + asked.width).toBeLessThanOrEqual(390)
  })

  test("what went unread is one line at the top, with the first system under it", async ({
    page,
  }) => {
    await mockServerMap(page, { map: withoutDocker })
    await page.goto("/map")
    await expect(page.locator(".react-flow__node").first()).toBeVisible()
    await still(page)
    const notes = page.locator("[data-slot=server-map]").getByRole("list", { name: "Not read" })
    await expect(notes.getByRole("listitem")).toHaveCount(1)
    await expect(notes).toContainText("Docker is not answering")
    await expect(notes.getByRole("link", { name: "Open Docker" })).toBeVisible()
    const line = (await notes.boundingBox())!
    expect(line.x).toBeGreaterThanOrEqual(0)
    expect(line.x + line.width).toBeLessThanOrEqual(390)
    const first = await at(page, "frame:system:dashboard:self")
    expect(first.y).toBeGreaterThanOrEqual(line.y + line.height)
  })

  test("a tap on a box floats the way to its page, and a tap on open ground takes it away", async ({
    page,
  }) => {
    const mock = await openPhone(page, "/map?system=system:project:1")
    const s = "system:project:1"
    await node(page, `${s}/db:1`).tap()
    const open = page.getByRole("link", { name: "Open shop-db" })
    await expect(open).toHaveAttribute("href", "/databases/1")
    await expect(open).toBeInViewport({ ratio: 1 })

    const f = await at(page, `frame:${s}`)
    await page.touchscreen.tap(f.x + f.width / 2, f.y + f.height + 12)
    await expect(open).toHaveCount(0)

    // A system's head opens the system.
    const head = (await frame(page, s).locator("[title], .map-name").first().boundingBox())!
    await page.touchscreen.tap(head.x + head.width / 2, head.y + head.height / 2)
    await page.getByRole("link", { name: "Open shop", exact: true }).click()
    await expect(page).toHaveURL(/\/deploy\/|\/projects\//)
    // Looking from a phone leaves the desk's arrangement as it was.
    expect(mock.saved.puts).toBe(0)
  })

  test("a finger dragged across a box slides the canvas and moves nothing", async ({ page }) => {
    const mock = await openPhone(page, "/map?system=system:project:1")
    const box = await at(page, "system:project:1/db:1")
    const before = await view(page)
    const cdp = await page.context().newCDPSession(page)
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] })
    for (let step = 1; step <= 6; step++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: from.x + step * 10, y: from.y + step * 15 }],
      })
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    await expect.poll(async () => (await view(page)).x).not.toBe(before.x)
    expect((await view(page)).y).toBeGreaterThan(before.y)
    expect(mock.saved.puts).toBe(0)
  })
})

test("nothing changes size but by the zoom: far out, every word is the same size, only smaller", async ({
  page,
}) => {
  await open(page, "/map?system=system:project:1")
  const title = frame(page, "system:project:1").locator(".map-name").first()
  const name = node(page, "system:project:1/db:1").locator(".map-name")
  const sizes = async () => ({
    title: await title.evaluate((el) => getComputedStyle(el).fontSize),
    name: await name.evaluate((el) => getComputedStyle(el).fontSize),
  })
  const near = await sizes()
  await page.getByRole("button", { name: "All", exact: true }).click()
  await expect.poll(async () => (await view(page)).zoom).toBeLessThan(0.3)
  expect(await sizes()).toEqual(near)
  await expect(node(page, "system:project:1/db:1")).not.toHaveCSS("opacity", "0.5")
})

test("a trackpad's two fingers slide the canvas and a pinch zooms it, as on a whiteboard", async ({
  page,
}) => {
  await open(page, "/map?system=system:project:1")
  const box = (await page.locator("[data-slot=server-map]").boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)

  const start = await view(page)
  await page.mouse.wheel(120, 80)
  await expect
    .poll(() => view(page))
    .toEqual({
      x: start.x - 120,
      y: start.y - 80,
      zoom: start.zoom,
    })

  // A pinch is a wheel with Ctrl held, which is also how a mouse zooms.
  const before = await view(page)
  await page.keyboard.down("Control")
  await page.mouse.wheel(0, -40)
  await page.keyboard.up("Control")
  await expect.poll(async () => (await view(page)).zoom).toBeGreaterThan(before.zoom)

  // The keys a whiteboard has: Ctrl+0 is the real size, Shift+1 everything.
  await page.keyboard.press("Control+0")
  await expect(page.getByRole("button", { name: "100%" })).toBeVisible()
  await page.keyboard.press("Shift+Digit1")
  await expect.poll(async () => (await view(page)).zoom).toBeLessThan(0.5)
})

test("a mouse drags the canvas by open ground, inside a system's frame as well as between them", async ({
  page,
}) => {
  await open(page, "/map?system=system:project:1")
  const f = await at(page, "frame:system:project:1")
  // Inside the frame, under its head, where no box is.
  const from = { x: f.x + 12, y: f.y + f.height - 12 }
  const start = await view(page)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 90, from.y - 40, { steps: 6 })
  await page.mouse.up()
  const after = await view(page)
  expect(after.x - start.x).toBeCloseTo(90, 0)
  expect(after.y - start.y).toBeCloseTo(-40, 0)
})

test("the arrows slide the canvas that has the keyboard, and move a chosen box as a drag does", async ({
  page,
}) => {
  // WCAG 2.5.7: what a drag does, a key does too. The gestures are unchanged.
  const mock = await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const flow = page.locator("[data-slot=server-map] .react-flow")
  // To the pixel: the canvas opens at a fraction.
  const seen = async () => {
    const v = await view(page)
    return { x: Math.round(v.x), y: Math.round(v.y), zoom: v.zoom }
  }

  // Arrows pressed elsewhere on the page are not the canvas's.
  const start = await seen()
  await page
    .getByRole("button", { name: /Search/ })
    .first()
    .focus()
  await page.keyboard.press("ArrowRight")
  expect(await seen()).toEqual(start)

  // The canvas is a stop of its own; with nothing chosen an arrow slides it a
  // step the way it points, and Shift a longer one.
  await flow.focus()
  await page.keyboard.press("ArrowRight")
  await expect.poll(seen).toEqual({ ...start, x: start.x - 48 })
  await page.keyboard.press("Shift+ArrowDown")
  await expect.poll(seen).toEqual({ ...start, x: start.x - 48, y: start.y - 240 })
  await page.keyboard.press("Shift+ArrowUp")
  await page.keyboard.press("ArrowLeft")
  await expect.poll(seen).toEqual(start)
  // Where the reader left the canvas is kept, as a slide by the pointer is.
  await expect.poll(() => (mock.saved.layout as { viewport?: unknown })?.viewport).toBeTruthy()

  // A chosen box moves by a step on the canvas, and is kept as a drag keeps it.
  const id = "system:stack:monitoring/volume:prom-data"
  const anchor = "system:stack:monitoring/container:c-prom"
  const offset = async () => {
    const [a, b] = [await at(page, id), await at(page, anchor)]
    const z = (await view(page)).zoom
    return { x: Math.round((a.x - b.x) / z), y: Math.round((a.y - b.y) / z) }
  }
  await node(page, id).click()
  await expect(inspector(page).getByRole("heading", { name: "prom-data" })).toBeVisible()
  const before = await offset()
  const camera = await seen()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Shift+ArrowRight")
  await expect.poll(offset).toEqual({ x: before.x + 40, y: before.y + 8 })
  // The box moved, not the camera.
  expect((await seen()).x).toBe(camera.x)
  await expect
    .poll(() => Object.keys((mock.saved.layout as { positions: object }).positions))
    .toEqual([id])

  // Let go, and the keyboard stays on the canvas, whose arrows slide it again.
  await page.keyboard.press("Escape")
  await expect(flow).toBeFocused()
  await page.keyboard.press("ArrowUp")
  await expect.poll(async () => (await seen()).y).toBe(camera.y + 48)
  expect(await offset()).toEqual({ x: before.x + 40, y: before.y + 8 })
})

test("a system's frame Enter picks moves with the arrows, everything in it with it", async ({
  page,
}) => {
  const mock = await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  const was = await at(page, `frame:${s}`)
  // Reached by Tab from the canvas, as a keyboard reaches it.
  await page.locator("[data-slot=server-map] .react-flow").focus()
  await page.keyboard.press("Tab")
  await frame(page, s).focus()
  await expect(frame(page, s)).toBeFocused()
  // The ring says where the keyboard is: on the frame's own box.
  const ring = await frame(page, s)
    .locator(":scope > *")
    .first()
    .evaluate((box) => getComputedStyle(box).outlineStyle)
  expect(ring).toBe("solid")
  // Walking onto it picks nothing, as on the diagram: the arrows slide the
  // canvas until Enter picks the frame.
  const slid = await view(page)
  await page.keyboard.press("ArrowRight")
  await expect.poll(async () => Math.round((await view(page)).x)).toBe(Math.round(slid.x) - 48)
  await page.keyboard.press("ArrowLeft")
  await expect.poll(async () => Math.round((await view(page)).x)).toBe(Math.round(slid.x))
  const camera = await view(page)
  expect(Math.round((await at(page, `frame:${s}`)).x)).toBe(Math.round(was.x))
  await page.keyboard.press("Enter")
  await page.keyboard.press("Shift+ArrowRight")
  await expect
    .poll(async () => Math.round(((await at(page, `frame:${s}`)).x - was.x) / camera.zoom))
    .toBe(40)
  expect(await view(page)).toEqual(camera)
  await expect
    .poll(() => Object.keys((mock.saved.layout as { frames?: object } | null)?.frames ?? {}))
    .toEqual([s])
})

test("a single pointer moves a box and a system from the inspector, one press at a time", async ({
  page,
}) => {
  // WCAG 2.5.7 is more than the keys of 2.1.1: what a drag does, a click or
  // a tap does too, with no drag and no keyboard.
  const mock = await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  const id = `${s}/volume:prom-data`
  const anchor = `${s}/container:c-prom`
  const offset = async () => {
    const [a, b] = [await at(page, id), await at(page, anchor)]
    const z = (await view(page)).zoom
    return { x: Math.round((a.x - b.x) / z), y: Math.round((a.y - b.y) / z) }
  }
  const moves = (name: string) => inspector(page).getByRole("group", { name: `Move ${name}` })

  // The chosen box: each press is the arrows' longer step, kept as a drag is,
  // and the camera stays where it was.
  await node(page, id).click()
  await expect(inspector(page).getByRole("heading", { name: "prom-data" })).toBeVisible()
  const before = await offset()
  const camera = await view(page)
  await moves("prom-data").getByRole("button", { name: "Move prom-data right" }).click()
  await moves("prom-data").getByRole("button", { name: "Move prom-data down" }).click()
  await expect.poll(offset).toEqual({ x: before.x + 40, y: before.y + 40 })
  expect(await view(page)).toEqual(camera)
  await expect
    .poll(() => Object.keys((mock.saved.layout as { positions?: object } | null)?.positions ?? {}))
    .toEqual([id])

  // A press on the system's head reads the system, and the buttons carry its
  // frame, with everything in it.
  const was = await at(page, `frame:${s}`)
  await frame(page, s).locator(".map-frame-grip").click()
  const group = inspector(page).locator("[data-slot=move-bar][data-verb=move]")
  await expect(group).toHaveCount(1)
  await expect(inspector(page).getByRole("heading", { name: "prom-data" })).toHaveCount(0)
  await group.getByRole("button", { name: / left$/ }).click()
  const zoom = (await view(page)).zoom
  await expect
    .poll(async () => Math.round(((await at(page, `frame:${s}`)).x - was.x) / zoom))
    .toBe(-40)
  expect(await offset()).toEqual({ x: before.x + 40, y: before.y + 40 })
  await expect
    .poll(() => Object.keys((mock.saved.layout as { frames?: object } | null)?.frames ?? {}))
    .toEqual([s])
})

test("a Move button answers Enter as a button, and the map stays where it is", async ({ page }) => {
  // The buttons stand inside the canvas's keys, where Enter on a chosen box
  // opens its page: pressed on a Move button, it moved the box and went.
  await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  const id = `${s}/volume:prom-data`
  const anchor = `${s}/container:c-prom`
  const offset = async () => {
    const [a, b] = [await at(page, id), await at(page, anchor)]
    const z = (await view(page)).zoom
    return { x: Math.round((a.x - b.x) / z), y: Math.round((a.y - b.y) / z) }
  }
  await node(page, id).click()
  const right = inspector(page)
    .getByRole("group", { name: "Move prom-data" })
    .getByRole("button", { name: "Move prom-data right" })
  const before = await offset()
  await right.focus()
  await page.keyboard.press("Enter")
  await expect.poll(offset).toEqual({ x: before.x + 40, y: before.y })
  // A page that had gone would have no button to press again.
  await page.keyboard.press("Enter")
  await expect.poll(offset).toEqual({ x: before.x + 80, y: before.y })
  await expect(right).toBeFocused()
  await expect(page).toHaveURL(/\/map\?/)
})

test("a click on open ground inside a system leaves the arrows sliding the canvas", async ({
  page,
}) => {
  // Open ground inside a system is its frame, and a click there puts the
  // keyboard on the frame. A browser calls anything focused `:focus-visible`
  // from the first key on, so the arrows took a clicked frame for one the
  // keyboard had walked onto: they moved the system and saved the move.
  const mock = await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  const f = await at(page, `frame:${s}`)
  // Inside the frame, under its head, where no box is.
  const ground = { x: f.x + 12, y: f.y + f.height - 12 }
  const seen = async () => {
    const v = await view(page)
    return { x: Math.round(v.x), y: Math.round(v.y) }
  }
  const placed = async () => {
    const [frameAt, v] = [await at(page, `frame:${s}`), await view(page)]
    return { x: Math.round((frameAt.x - v.x) / v.zoom), y: Math.round((frameAt.y - v.y) / v.zoom) }
  }

  await page.mouse.click(ground.x, ground.y)
  await expect(frame(page, s)).toBeFocused()
  const start = await seen()
  const was = await placed()
  await page.keyboard.press("ArrowRight")
  await expect.poll(seen).toEqual({ x: start.x - 48, y: start.y })
  expect(await placed()).toEqual(was)

  // By its head too, which a click answers by showing the system.
  await frame(page, s).locator(".map-frame-grip").click()
  await page.keyboard.press("ArrowLeft")
  await expect.poll(seen).toEqual(start)
  expect(await placed()).toEqual(was)

  // And after keys have been pressed: a click is still a click.
  await page.mouse.click(ground.x, ground.y)
  await page.keyboard.press("Shift+ArrowDown")
  await expect.poll(seen).toEqual({ x: start.x, y: start.y - 240 })
  expect(await placed()).toEqual(was)
  // Where the canvas was left is kept, and no system was moved.
  await expect
    .poll(() => (mock.saved.layout as { viewport?: unknown } | null)?.viewport)
    .toBeTruthy()
  expect(Object.keys((mock.saved.layout as { frames?: object }).frames ?? {})).toEqual([])
})

test("a system is carried by its head, everything in it with it, and stays where it was put", async ({
  page,
}) => {
  const mock = await open(page, "/map?system=system:stack:monitoring")
  const s = "system:stack:monitoring"
  const head = frame(page, s).locator(".map-frame-grip")
  const was = {
    frame: await at(page, `frame:${s}`),
    box: await at(page, `${s}/container:c-grafana`),
  }
  const grip = (await head.boundingBox())!
  const camera = await view(page)
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  // Into open ground, left of the first column and short of the system above:
  // put down over another, it would land beside it instead (below).
  await page.mouse.move(grip.x + grip.width / 2 - 160, grip.y + grip.height / 2 - 30, { steps: 8 })
  await page.mouse.up()

  const now = {
    frame: await at(page, `frame:${s}`),
    box: await at(page, `${s}/container:c-grafana`),
  }
  expect(now.frame.x - was.frame.x).toBeCloseTo(-160, 0)
  expect(now.frame.y - was.frame.y).toBeCloseTo(-30, 0)
  expect(now.box.x - was.box.x).toBeCloseTo(-160, 0)
  expect(now.box.y - was.box.y).toBeCloseTo(-30, 0)

  await expect.poll(() => mock.saved.puts).toBeGreaterThan(0)
  const saved = mock.saved.layout as { frames: Record<string, { x: number; y: number }> }
  expect(Object.keys(saved.frames)).toEqual([s])
  // Picking it up and putting it down is not a click: the camera stayed put.
  expect(await view(page)).toEqual(camera)

  await page.reload()
  await expect(frame(page, s)).toBeVisible()
  // Everything in view, so the system it is measured against is drawn too.
  await page.getByRole("button", { name: "All", exact: true }).click()
  await still(page)
  const other = "system:stack:data"
  const gap = async () => {
    const [a, b] = [await at(page, `frame:${s}`), await at(page, `frame:${other}`)]
    const z = (await view(page)).zoom
    return { x: Math.round((a.x - b.x) / z), y: Math.round((a.y - b.y) / z) }
  }
  const kept = await gap()
  // Across the reload it is still where it was put against a system nobody carried.
  expect(kept.x).not.toBe(0)
  await page.getByRole("button", { name: /Tidy up/ }).click()
  await expect.poll(() => Object.keys((mock.saved.layout as { frames: object }).frames)).toEqual([])
  await expect.poll(gap).not.toEqual(kept)
})

test("no box's words run out of it, however long a name or a state is", async ({ page }) => {
  const long = (i: MapItem): MapItem => ({
    ...i,
    name: `${i.name}-with-a-name-longer-than-any-box`,
    state: i.state && `${i.state} and a good deal more besides`,
    detail: i.detail && `${i.detail} · and a long tail of detail`,
    facts: i.facts?.map((f) => ({ ...f, value: `${f.value} and a long tail` })),
  })
  for (const map of [
    busyMap,
    {
      ...busyMap,
      kinds: busyMap.kinds.map((k) => ({
        ...k,
        items: (k.items as MapItem[] | undefined)?.map(long),
      })),
    },
  ]) {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await mockServerMap(page, { map: map as typeof busyMap })
    await page.goto("/map")
    await expect(page.locator(".react-flow__node").first()).toBeVisible()
    await page.getByRole("button", { name: "All", exact: true }).click()
    await expect.poll(async () => (await view(page)).zoom).toBeLessThan(0.3)
    const spilled = await page.evaluate(() => {
      const out: string[] = []
      const vp = document.querySelector(".react-flow__viewport") as HTMLElement
      const zoom = new DOMMatrix(getComputedStyle(vp).transform).a
      for (const n of document.querySelectorAll<HTMLElement>(".react-flow__node")) {
        const r = n.getBoundingClientRect()
        for (const el of n.querySelectorAll<HTMLElement>("*")) {
          // A port sits on the outline, the shared tag on the corner, and a
          // frame's edges, which it is sized by, astride its outline, by design.
          if (el.closest(".react-flow__handle, [title^='Also drawn in'], .map-frame-edge")) continue
          const e = el.getBoundingClientRect()
          if (!e.width || !e.height) continue
          const over =
            Math.max(r.left - e.left, e.right - r.right, r.top - e.top, e.bottom - r.bottom) / zoom
          if (over > 1)
            out.push(`${n.dataset.id}: ${el.textContent?.slice(0, 30)} by ${Math.round(over)}px`)
        }
      }
      return out
    })
    expect(spilled).toEqual([])
  }
})

test("thirty checkouts nothing claims stand in rows, not in one column", async ({ page }) => {
  const checkouts = Array.from({ length: 30 }, (_, i) => ({
    id: `repo:/home/deploy/checkouts/c${i}`,
    name: `checkout-${String(i).padStart(2, "0")}`,
    tone: i < 3 ? "warning" : "ok",
    state: i < 3 ? `${i + 2} changes` : "clean",
    href: `/git?repo=c${i}`,
    product: "git",
    detail: "main",
  }))
  const crowded = {
    ...busyMap,
    kinds: busyMap.kinds.map((k) =>
      k.key === "repositories" ? { ...k, items: [...k.items, ...checkouts] } : k,
    ),
  }
  await open(page, "/map?system=system:loose", { map: crowded as typeof busyMap })
  await still(page)

  // What it holds leads with what there is most of, in the rail and on its head.
  await expect(railRow(page, "system:loose")).toContainText("31 checkouts")
  await expect(frame(page, "system:loose")).toContainText("31 checkouts")

  const drawn = page.locator('.react-flow__node[data-id^="system:loose/"]')
  await expect(drawn).toHaveCount(35)
  const outline = await at(page, "frame:system:loose")
  expect(outline.width).toBeGreaterThan(outline.height)
  const boxes = await drawn.evaluateAll((nodes) =>
    nodes.map((n) => {
      const r = n.getBoundingClientRect()
      return { id: (n as HTMLElement).dataset.id, x: r.x, y: r.y, right: r.right, bottom: r.bottom }
    }),
  )
  for (const a of boxes) {
    expect(a.x, a.id).toBeGreaterThanOrEqual(outline.x)
    expect(a.y, a.id).toBeGreaterThanOrEqual(outline.y)
    expect(a.right, a.id).toBeLessThanOrEqual(outline.x + outline.width)
    expect(a.bottom, a.id).toBeLessThanOrEqual(outline.y + outline.height)
    for (const b of boxes) {
      if (a === b) continue
      const apart =
        a.right <= b.x + 0.5 ||
        b.right <= a.x + 0.5 ||
        a.bottom <= b.y + 0.5 ||
        b.bottom <= a.y + 0.5
      expect(apart, `${a.id} over ${b.id}`).toBe(true)
    }
  }
  // The whole of it reads at once: it is not zoomed out to fit a tower.
  expect((await view(page)).zoom).toBeGreaterThan(0.5)
})

test("a server with nothing on it offers the first deployment, and says what it could not read", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  await mockServerMap(page, { map: freshMap })
  await page.goto("/map")
  await expect(page.getByText("Nothing to draw yet")).toBeVisible()
  await expect(page.getByRole("link", { name: "Deploy a project" })).toHaveAttribute(
    "href",
    "/deploy/new",
  )
  // Said in the inspector, as on its way rather than as a failure.
  await expect(inspector(page).getByRole("list", { name: "Not read" })).toHaveText(
    "Still reading certificates",
  )
  await expect(page.locator("[data-slot=server-map]").getByText(/Still reading/)).toHaveCount(0)
})

test("with no place left behind, a crowded server opens on the dashboard's own system, readable", async ({
  page,
}) => {
  const mock = await open(page)
  await still(page)
  await expect(railRow(page, "system:dashboard:self")).toHaveAttribute("aria-current", "true")
  await expect(inspector(page).getByRole("heading", { name: "Just Dashboard" })).toBeVisible()
  expect((await view(page)).zoom).toBeGreaterThanOrEqual(0.5)
  // Its head is on the canvas, at the start of the diagram.
  const canvas = (await page.locator("[data-slot=server-map]").boundingBox())!
  const first = await at(page, "frame:system:dashboard:self")
  expect(first.x).toBeGreaterThanOrEqual(canvas.x)
  expect(first.y).toBeGreaterThanOrEqual(canvas.y)
  expect(first.y).toBeLessThan(canvas.y + canvas.height / 2)
  // Looked at, not chosen: nothing was written down as the reader's.
  expect(mock.saved.puts).toBe(0)

  // All is still everything, however small, and Fit the whole of a system.
  await page.getByRole("button", { name: "All", exact: true }).click()
  await expect.poll(async () => (await view(page)).zoom).toBeLessThan(0.3)
  await expect(inspector(page).getByRole("heading", { name: "17 systems" })).toBeVisible()
})

test("a server whose systems can all be read at once still opens on all of them", async ({
  page,
}) => {
  const few = {
    ...busyMap,
    kinds: busyMap.kinds.map((k) => (k.key === "dashboard" ? k : { ...k, items: [], total: 0 })),
    links: [],
  } as typeof busyMap
  await open(page, "/map", { map: few })
  await still(page)
  await expect(rail(page).locator("[aria-current=true]")).toHaveCount(0)
  await expect(inspector(page).getByRole("heading", { name: /^1 system$/ })).toBeVisible()
})

test("the place the reader left is kept over the page's own choice", async ({ page }) => {
  await open(page, "/map", {
    layout: { version: 2, positions: {}, frames: {}, focus: "system:project:1" },
  })
  await still(page)
  await expect(railRow(page, "system:project:1")).toHaveAttribute("aria-current", "true")
  await expect(railRow(page, "system:dashboard:self")).not.toHaveAttribute("aria-current", "true")
})

test("what Docker did not answer for is one line in the inspector, not four over the canvas", async ({
  page,
}) => {
  await open(page, "/map", { map: withoutDocker })
  const notes = inspector(page).getByRole("list", { name: "Not read" })
  await expect(notes.getByRole("listitem")).toHaveCount(1)
  await expect(notes).toContainText(
    "Docker is not answering: containers, stacks and volumes not drawn",
  )
  await expect(notes.getByRole("link", { name: "Open Docker" })).toHaveAttribute("href", "/docker")
  // The client's question is one press away, never the line.
  await expect(notes.getByText(daemon)).toBeHidden()
  await notes.getByText("What the server said").click()
  await expect(notes.getByText(daemon)).toBeVisible()
  // Nothing is said over the canvas while the inspector says it.
  const canvas = page.locator("[data-slot=server-map]")
  await expect(canvas.getByText(/Docker is not answering/)).toHaveCount(0)
  await expect(canvas.getByText(/not read/)).toHaveCount(0)
  // It stays through every view of the inspector.
  await railRow(page, "system:project:1").click()
  await expect(notes).toContainText("Docker is not answering")

  // With the inspector put away the same line floats on the canvas, once.
  await canvas.getByRole("button", { name: /Hide the inspector/ }).click()
  const floating = canvas.getByRole("list", { name: "Not read" })
  await expect(floating.getByRole("listitem")).toHaveCount(1)
  await expect(floating.getByRole("link", { name: "Open Docker" })).toBeVisible()
  await expect(floating.getByText("What the server said")).toHaveCount(0)
})

test("unread sources keep independent keyboard disclosures", async ({ page }) => {
  const reason = "systemd did not answer"
  await open(page, "/map?system=system:project:1", {
    map: {
      ...withoutDocker,
      kinds: withoutDocker.kinds.map((kind) =>
        kind.key === "services" ? { ...kind, state: "unread", reason } : kind,
      ),
    },
  })
  await node(page, "system:project:1/db:1").click()
  const chosen = inspector(page).getByRole("heading", { name: "shop-db" })
  await expect(chosen).toBeVisible()
  const notes = inspector(page).getByRole("list", { name: "Not read" })
  const summaries = notes.locator("summary")
  await expect(summaries).toHaveCount(2)
  await summaries.first().press("Enter")
  await expect(notes.getByText(daemon)).toBeVisible()
  await expect(notes.getByText(reason)).toBeHidden()
  await summaries.last().press("Space")
  await expect(notes.getByText(reason)).toBeVisible()
  await summaries.first().press("Enter")
  await expect(summaries.first()).toBeFocused()
  await expect(notes.getByText(daemon)).toBeHidden()
  await expect(notes.getByText(reason)).toBeVisible()
  await expect(chosen).toBeVisible()
  await expect(page).toHaveURL(/\/map\?/)
})

test("on this server is a row for each kind, and a row lights that kind's boxes on the canvas", async ({
  page,
}) => {
  await open(page)
  await page.getByRole("button", { name: "All", exact: true }).click()
  await still(page)
  const rows = inspector(page).locator("button[data-kind]")
  await expect(rows.first()).toBeVisible()
  await expect(inspector(page).locator("dl")).toHaveCount(0)
  const databases = inspector(page).locator('button[data-kind="databases"]')
  await expect(databases).toHaveAttribute("aria-pressed", "false")
  await expect(databases.locator("svg")).toHaveCount(1)
  // One height, with the figure at the end of each.
  const heights = await rows.evaluateAll((all) =>
    all.map((row) => Math.round(row.getBoundingClientRect().height)),
  )
  expect(new Set(heights).size).toBe(1)

  await databases.click()
  await expect(databases).toHaveAttribute("aria-pressed", "true")
  await still(page)
  // Every database drawn is lit and what is not one steps back.
  const lit = page.locator('.react-flow__node[data-id$="/db:1"]').first()
  await expect(lit).toBeVisible()
  await expect(lit.locator(".opacity-35")).toHaveCount(0)
  await expect.poll(() => page.locator(".react-flow__node .opacity-35").count()).toBeGreaterThan(0)
  // The whole view stays, so another kind is one press away, and the same
  // row or Escape lets them go.
  await expect(inspector(page).getByRole("heading", { name: "17 systems" })).toBeVisible()
  await databases.click()
  await expect(databases).toHaveAttribute("aria-pressed", "false")
  await expect(page.locator(".react-flow__node .opacity-35")).toHaveCount(0)
})

/** Every system's frame on the canvas, in the canvas's own units. */
async function frames(page: Page) {
  const zoom = (await view(page)).zoom
  // Read in one go: a frame the canvas stops drawing between a list and a
  // read of each was "not drawn".
  return page.locator(".react-flow__node-systemFrame").evaluateAll(
    (els, z) =>
      els.map((el) => {
        const b = el.getBoundingClientRect()
        const id = (el as HTMLElement).dataset.id!
        return { id, x: b.x / z, y: b.y / z, width: b.width / z, height: b.height / z }
      }),
    zoom,
  )
}

const apart = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) =>
  a.x + a.width <= b.x + 1 ||
  b.x + b.width <= a.x + 1 ||
  a.y + a.height <= b.y + 1 ||
  b.y + b.height <= a.y + 1

async function noFrameOverAnother(page: Page) {
  const all = await frames(page)
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      expect(apart(all[i], all[j]), `${all[i].id} over ${all[j].id}`).toBe(true)
    }
  }
}

/** Opens a frame's own menu from its head. */
async function frameMenu(page: Page, system: string) {
  const head = frame(page, system).locator(".map-frame-grip")
  await head.hover()
  await head.getByRole("button", { name: /^More actions for / }).click()
  return page.getByRole("menu")
}

test("a system's frame is opaque, so nothing of another is read through it", async ({ page }) => {
  await open(page, "/map?system=system:stack:monitoring")
  const ground = await frame(page, "system:stack:monitoring")
    .locator(".map-frame-ground")
    .first()
    .evaluate((el) => {
      const probe = document.createElement("canvas").getContext("2d")!
      probe.fillStyle = getComputedStyle(el).backgroundColor
      probe.fillRect(0, 0, 1, 1)
      return probe.getImageData(0, 0, 1, 1).data[3]
    })
  expect(ground).toBe(255)
})

test("a system carried onto another is put down beside it, and the place is kept", async ({
  page,
}) => {
  const mock = await open(page, "/map")
  await page.getByRole("button", { name: "All", exact: true }).click()
  await still(page)
  const s = "system:stack:monitoring"
  const t = "system:stack:data"
  const before = await frames(page)
  const onto = await at(page, `frame:${t}`)
  const head = (await frame(page, s).locator(".map-frame-grip").boundingBox())!
  await page.mouse.move(head.x + 30, head.y + head.height / 2)
  await page.mouse.down()
  // Its head put down in the middle of the other system.
  await page.mouse.move(onto.x + onto.width / 2, onto.y + onto.height / 2, { steps: 10 })
  await page.mouse.up()
  await noFrameOverAnother(page)
  await expect.poll(() => mock.saved.puts).toBeGreaterThan(0)
  const saved = () => (mock.saved.layout as { frames: Record<string, unknown> }).frames
  await expect.poll(() => Object.keys(saved())).toEqual([s])
  const after = await frames(page)
  const by = (list: typeof after, id: string) => list.find((f) => f.id === `frame:${id}`)!
  // Nothing moves for a carry: what it was dropped on stands where it stood.
  for (const f of before.filter((f) => f.id !== `frame:${s}`)) {
    const now = after.find((g) => g.id === f.id)!
    expect(Math.abs(now.x - f.x) + Math.abs(now.y - f.y), f.id).toBeLessThan(1)
  }
  // And it lands against it, the least room between them.
  const a = by(after, s)
  const b = by(after, t)
  const between = Math.max(
    b.x - (a.x + a.width),
    a.x - (b.x + b.width),
    b.y - (a.y + a.height),
    a.y - (b.y + b.height),
  )
  expect(between).toBeGreaterThanOrEqual(23)
  expect(between).toBeLessThan(26)

  await page.reload()
  await page.getByRole("button", { name: "All", exact: true }).click()
  await still(page)
  await noFrameOverAnother(page)
  const kept = await frames(page)
  // Where it was put against the other, across the reload.
  expect(by(kept, s).x - by(kept, t).x).toBeCloseTo(a.x - b.x, 0)
  expect(by(kept, s).y - by(kept, t).y).toBeCloseTo(a.y - b.y, 0)
})

test("a box let go of over another in its system stands beside it", async ({ page }) => {
  const mock = await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  const id = `${s}/volume:prom-data`
  const onto = await at(page, `${s}/volume:grafana-storage`)
  const from = await at(page, id)
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(onto.x + onto.width / 2, onto.y + onto.height / 2 + 4, { steps: 8 })
  await page.mouse.up()
  await expect.poll(() => mock.saved.puts).toBeGreaterThan(0)
  const a = await at(page, id)
  const b = await at(page, `${s}/volume:grafana-storage`)
  expect(apart(a, b)).toBe(true)
  // Moved, not sent back where it stood: beside the other, the 12px two boxes keep.
  expect(Math.abs(a.x - from.x) + Math.abs(a.y - from.y)).toBeGreaterThan(20)
  const zoom = (await view(page)).zoom
  const between = Math.max(
    b.x - (a.x + a.width),
    a.x - (b.x + b.width),
    b.y - (a.y + a.height),
    a.y - (b.y + b.height),
  )
  expect(between / zoom).toBeGreaterThan(11)
  expect(between / zoom).toBeLessThan(13)
})

test("a box dragged past its frame's edge grows it, and the system beside makes room", async ({
  page,
}) => {
  const mock = await open(page, "/map")
  await page.getByRole("button", { name: "All", exact: true }).click()
  await still(page)
  const s = "system:stack:monitoring"
  const id = `${s}/volume:prom-data`
  const from = await at(page, id)
  const f = await at(page, `frame:${s}`)
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  // Far past the frame's foot, where the systems under it stood.
  await page.mouse.move(from.x + from.width / 2, f.y + f.height + 160, { steps: 10 })
  await page.mouse.up()
  await expect.poll(() => mock.saved.puts).toBeGreaterThan(0)
  await noFrameOverAnother(page)
  // The frame grew round it.
  expect((await at(page, `frame:${s}`)).height - f.height).toBeGreaterThan(100)
  // What it grew into moved, and where it moved to is kept with the drag (All's own save,
  // of the system last read, may land first).
  const pushed = () =>
    Object.keys((mock.saved.layout as { frames?: Record<string, unknown> } | null)?.frames ?? {})
  await expect.poll(() => pushed().length).toBeGreaterThan(0)
  expect(pushed()).not.toContain(s)
})

test("a frame grown and shrunk again before it is let go gives back the room it took", async ({
  page,
}) => {
  const mock = await open(page, "/map")
  await page.getByRole("button", { name: "All", exact: true }).click()
  await still(page)
  // All forgets the system last read, which is a save of its own.
  await expect.poll(() => mock.saved.puts).toBe(1)
  const s = "system:stack:monitoring"
  const before = await frames(page)
  const corner = (await frame(page, s).locator('[data-edge="se"]').boundingBox())!
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2)
  await page.mouse.down()
  await page.mouse.move(corner.x + 260, corner.y + 260, { steps: 10 })
  // While it is held, what it grows into makes room.
  const held = await frames(page)
  const moved = held.filter((g) => {
    const was = before.find((f) => f.id === g.id)!
    return g.id !== `frame:${s}` && Math.abs(g.x - was.x) + Math.abs(g.y - was.y) > 1
  })
  expect(moved.length).toBeGreaterThan(0)
  // Back to where it began, and let go: everything is where it stood.
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2, { steps: 10 })
  await page.mouse.up()
  const after = await frames(page)
  for (const f of before) {
    const now = after.find((g) => g.id === f.id)!
    expect(Math.abs(now.x - f.x) + Math.abs(now.y - f.y), f.id).toBeLessThan(1)
    expect(Math.abs(now.width - f.width) + Math.abs(now.height - f.height), f.id).toBeLessThan(1)
  }
  // A size that ends where it began is no size, and nothing is written.
  // Fixed wait for a non-event: a size that ends where it began writes nothing.
  await page.waitForTimeout(1500)
  expect(mock.saved.puts).toBe(1)
})

test("a frame is sized from its left edge as well, its right edge staying put", async ({
  page,
}) => {
  const mock = await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  const was = await at(page, `frame:${s}`)
  const edge = (await frame(page, s).locator('[data-edge="w"]').boundingBox())!
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2)
  await page.mouse.down()
  await page.mouse.move(edge.x + edge.width / 2 - 120, edge.y + edge.height / 2, { steps: 8 })
  await page.mouse.up()
  const now = await at(page, `frame:${s}`)
  expect(was.x - now.x).toBeGreaterThan(100)
  expect(now.x + now.width).toBeCloseTo(was.x + was.width, 0)
  await expect
    .poll(
      () =>
        (mock.saved.layout as { sections?: Record<string, { rect?: { x: number } }> } | null)
          ?.sections?.[s]?.rect?.x ?? 0,
    )
    .toBeLessThan(0)
})

test("folding a system lets go of the box chosen in it; a menu choice leaves it chosen", async ({
  page,
}) => {
  await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  await node(page, `${s}/container:c-grafana`).click()
  await expect(inspector(page).getByRole("group", { name: "Move grafana" })).toBeVisible()
  // A colour from the frame's menu is the frame's: the box stays chosen.
  let menu = await frameMenu(page, s)
  await menu.getByRole("menuitem", { name: "Colour" }).hover()
  await page.getByRole("menuitemcheckbox", { name: /^Red/ }).click()
  await expect(frame(page, s).locator(".map-frame")).toHaveAttribute("data-map-tint", "red")
  await expect(inspector(page).getByRole("group", { name: "Move grafana" })).toBeVisible()
  // Folded, the box is not drawn, so it is chosen no longer.
  menu = await frameMenu(page, s)
  await menu.getByRole("menuitem", { name: "Fold" }).click()
  await expect(node(page, `${s}/container:c-grafana`)).toHaveCount(0)
  await expect(inspector(page).getByRole("group", { name: "Move grafana" })).toHaveCount(0)
})

test("a system's place given back by Reset is beside what stands there now", async ({ page }) => {
  const mock = await open(page, "/map")
  await page.getByRole("button", { name: "All", exact: true }).click()
  await still(page)
  const s = "system:stack:monitoring"
  const t = "system:stack:data"
  /** Where a frame stands on the canvas's own scale, whatever the view. */
  const corner = async (id: string) => {
    const v = await view(page)
    const flow = (await page.locator(".react-flow").boundingBox())!
    const b = await at(page, `frame:${id}`)
    return { x: (b.x - flow.x - v.x) / v.zoom, y: (b.y - flow.y - v.y) / v.zoom }
  }
  const home = await corner(s)
  // Data carried to where the atlas puts monitoring, which was given a colour.
  mock.saved.layout = {
    version: 2,
    positions: {},
    frames: { [t]: { x: Math.round(home.x), y: Math.round(home.y) } },
    sections: { [s]: { tint: "red" } },
  }
  await page.reload()
  await page.getByRole("button", { name: "All", exact: true }).click()
  await still(page)
  const before = await corner(t)
  const menu = await frameMenu(page, s)
  await menu.getByRole("menuitem", { name: "Reset" }).click()
  await expect(frame(page, s).locator(".map-frame")).toHaveAttribute("data-map-tint", "green")
  await still(page)
  // Data, which the reader put there, stays; monitoring stands beside it.
  const after = await corner(t)
  expect(Math.abs(after.x - before.x) + Math.abs(after.y - before.y)).toBeLessThan(2)
  await noFrameOverAnother(page)
  await expect
    .poll(() => (mock.saved.layout as { frames: Record<string, unknown> }).frames[t])
    .toEqual({ x: Math.round(home.x), y: Math.round(home.y) })
})

test("a frame is sized by its corner, makes room, and keeps its size across a reload", async ({
  page,
}) => {
  const mock = await open(page, "/map")
  await page.getByRole("button", { name: "All", exact: true }).click()
  await still(page)
  const s = "system:stack:monitoring"
  const was = await at(page, `frame:${s}`)
  await frame(page, s).hover()
  const corner = (await frame(page, s).locator('[data-edge="se"]').boundingBox())!
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2)
  await page.mouse.down()
  await page.mouse.move(corner.x + 140, corner.y + 90, { steps: 8 })
  await page.mouse.up()
  const now = await at(page, `frame:${s}`)
  expect(now.width - was.width).toBeGreaterThan(100)
  expect(now.height - was.height).toBeGreaterThan(60)
  // The corner it was taken by is where it was let go: not a click that reads the system.
  expect(now.x).toBeCloseTo(was.x, 0)
  await noFrameOverAnother(page)
  await expect
    .poll(
      () =>
        (mock.saved.layout as { sections?: Record<string, { rect?: unknown }> } | null)?.sections?.[
          s
        ]?.rect,
    )
    .toBeTruthy()

  await page.reload()
  await page.getByRole("button", { name: "All", exact: true }).click()
  await still(page)
  const kept = await at(page, `frame:${s}`)
  expect(kept.width / kept.height).toBeCloseTo(now.width / now.height, 1)

  // Tidy up puts its size back with everything else.
  await page.getByRole("button", { name: /Tidy up/ }).click()
  await expect
    .poll(() => Object.keys((mock.saved.layout as { sections: object }).sections))
    .toEqual([])
})

test("a frame's colour, outline and fold are chosen from its head and kept", async ({ page }) => {
  const mock = await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  const look = frame(page, s).locator(".map-frame")
  // A Compose stack is a folder in green until it is given another look.
  await expect(look).toHaveAttribute("data-shape", "folder")
  await expect(look).toHaveAttribute("data-map-tint", "green")

  let menu = await frameMenu(page, s)
  await menu.getByRole("menuitem", { name: "Colour" }).hover()
  await page.getByRole("menuitemcheckbox", { name: "Red" }).click()
  await expect(look).toHaveAttribute("data-map-tint", "red")

  menu = await frameMenu(page, s)
  await menu.getByRole("menuitem", { name: "Shape" }).hover()
  await page.getByRole("menuitemcheckbox", { name: "Window" }).click()
  await expect(look).toHaveAttribute("data-shape", "window")

  // Folded, it is its head: nothing in it is drawn.
  await frame(page, s).locator(".map-frame-grip").hover()
  await page.getByRole("button", { name: "Fold monitoring" }).click()
  await expect(node(page, `${s}/container:c-grafana`)).toHaveCount(0)
  await expect(look).toHaveAttribute("data-folded", "")
  const head = await at(page, `frame:${s}`)
  const zoom = (await view(page)).zoom
  expect(Math.round(head.height / zoom)).toBe(64)

  await expect
    .poll(() => (mock.saved.layout as { sections?: Record<string, unknown> } | null)?.sections?.[s])
    .toEqual({ tint: "red", shape: "window", folded: true })
  await page.reload()
  await expect(frame(page, s).locator(".map-frame")).toHaveAttribute("data-folded", "")
  await expect(frame(page, s).locator(".map-frame")).toHaveAttribute("data-map-tint", "red")

  // Choosing one of its boxes from the inspector unfolds it.
  await frame(page, s).locator(".map-frame-grip").click()
  await inspector(page)
    .getByRole("button", { name: /^grafana running/ })
    .click()
  await expect(node(page, `${s}/container:c-grafana`)).toBeVisible()

  // Reset forgets the look.
  menu = await frameMenu(page, s)
  await menu.getByRole("menuitem", { name: "Reset" }).click()
  await expect(frame(page, s).locator(".map-frame")).toHaveAttribute("data-shape", "folder")
  await expect
    .poll(() => (mock.saved.layout as { sections?: Record<string, unknown> } | null)?.sections?.[s])
    .toBeUndefined()
})

test("a single pointer sizes a system's frame from the inspector", async ({ page }) => {
  // WCAG 2.5.7, as for Move: what a drag of the frame's corner does, a press does.
  const mock = await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  await frame(page, s).locator(".map-frame-grip").click()
  const was = await at(page, `frame:${s}`)
  const sizes = inspector(page).getByRole("group", { name: "Size monitoring" })
  await sizes.getByRole("button", { name: "Make monitoring wider" }).click()
  await sizes.getByRole("button", { name: "Make monitoring taller" }).click()
  const zoom = (await view(page)).zoom
  await expect
    .poll(async () => Math.round(((await at(page, `frame:${s}`)).width - was.width) / zoom))
    .toBe(40)
  await expect
    .poll(async () => Math.round(((await at(page, `frame:${s}`)).height - was.height) / zoom))
    .toBe(40)
  await expect
    .poll(
      () =>
        (mock.saved.layout as { sections?: Record<string, { rect?: unknown }> } | null)?.sections?.[
          s
        ]?.rect,
    )
    .toBeTruthy()
})

test("a box or a system brought back to where it stood saves nothing", async ({ page }) => {
  const mock = await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  // Fixed wait for a non-event: the opening saves have stopped before the count is taken.
  await page.waitForTimeout(1200)
  const puts = mock.saved.puts
  // Away from the canvas's edges, where a drag would slide the canvas with it.
  const there = async (
    box: { x: number; y: number; width: number; height: number },
    by: { x: number; y: number },
    hold = 0,
  ) => {
    const x = box.x + Math.min(30, box.width / 2)
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    // A box's drag takes hold once the pointer has gone a pixel or two, and
    // follows it from there; a system is carried from the press itself.
    await page.mouse.move(x + hold, y)
    await page.mouse.move(x + by.x, y + by.y, { steps: 8 })
    await page.mouse.move(x + hold, y, { steps: 8 })
    await page.mouse.up()
  }
  const word = page.locator("[data-slot=map-saved]")
  const box = "system:stack:monitoring/volume:prom-data"
  const was = await at(page, box)
  await there(was, { x: -60, y: 30 }, 3)
  // Read once, not waited for: a wrong save says "Saving" at once, and goes again.
  // Fixed wait for a non-event: no "Saving" is said for a box put back.
  await page.waitForTimeout(300)
  expect(await word.count()).toBe(0)
  // Pressed on its logo, which the browser took for a drag of the image: the
  // pointer was cancelled and the system put down a few pixels into its carry.
  const logo = frame(page, "system:stack:monitoring").locator(".map-frame-grip img").first()
  await there((await logo.boundingBox())!, { x: 90, y: 40 })
  // Fixed wait for a non-event: no "Saving" is said for a system put back.
  await page.waitForTimeout(300)
  expect(await word.count()).toBe(0)
  // Fixed wait for a non-event: nothing is saved for a box put back.
  await page.waitForTimeout(1500)
  const now = await at(page, box)
  expect(Math.abs(now.x - was.x) + Math.abs(now.y - was.y)).toBeLessThan(1)
  expect(mock.saved.puts).toBe(puts)
  expect(await word.count()).toBe(0)
})

test.describe("the save sent as the page goes", () => {
  const id = "system:stack:monitoring/volume:prom-data"
  const word = (page: Page) => page.locator("[data-slot=map-saved]")

  /**
   * Every save's place for the box, in the order sent. The saves numbered in
   * `held` wait until `answer(n, refuse)` refuses them or lets them through.
   */
  async function holdSaves(page: Page, held: number[]) {
    const sent: (number | undefined)[] = []
    const answers = new Map<number, (refuse: boolean) => void>()
    const gates = new Map<number, Promise<boolean>>()
    for (const n of held) gates.set(n, new Promise((done) => answers.set(n, done)))
    await page.route("**/api/v1/map/layout*", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback()
      const body = route.request().postDataJSON() as {
        layout: { positions?: Record<string, { x: number }> }
      }
      const n = sent.length
      sent.push(body.layout.positions?.[id]?.x)
      if (await gates.get(n)) {
        return route.fulfill({ status: 500, body: JSON.stringify({ error: "busy" }) })
      }
      await route.fallback()
    })
    return { sent, answer: (n: number, refuse: boolean) => answers.get(n)!(refuse) }
  }

  async function drag(page: Page, dx: number) {
    const from = await at(page, id)
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2 + dx, from.y + from.height / 2, { steps: 5 })
    await page.mouse.up()
  }

  /** Drags the box, and the page goes the moment the change is made, before its save. */
  async function dragThenLeave(page: Page) {
    await page.evaluate(() => {
      const o = new MutationObserver(() => {
        if (document.querySelector("[data-slot=map-saved]")?.textContent !== "Saving") return
        o.disconnect()
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }))
      })
      o.observe(document.body, { subtree: true, childList: true, characterData: true })
    })
    await drag(page, 60)
  }

  const show = (page: Page) =>
    page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
    )

  test("shown again, what was waiting as it went is sent once more", async ({ page }) => {
    const mock = await open(page, "/map?system=system:stack:monitoring")
    await still(page)
    const { sent, answer } = await holdSaves(page, [0])
    await dragThenLeave(page)
    await expect.poll(() => sent.length).toBe(1)
    // Answered or not, nothing more is sent while the page is away: its own
    // save was put off by the page going.
    answer(0, true)
    // Fixed wait for a non-event: nothing more is sent while the page is away.
    await page.waitForTimeout(1500)
    expect(sent).toHaveLength(1)
    // Shown again, it is sent once more: what became of the other is not known.
    await show(page)
    await expect.poll(() => sent.length).toBe(2)
    expect(sent[1]).toBe(sent[0])
    await expect(word(page)).toHaveText("Saved")
    expect(
      (mock.saved.layout as { positions: Record<string, { x: number }> }).positions[id].x,
    ).toBe(sent[0])
  })

  test("a newer change on a page shown again goes after the request sent as it went", async ({
    page,
  }) => {
    const mock = await open(page, "/map?system=system:stack:monitoring")
    await still(page)
    const { sent, answer } = await holdSaves(page, [0])
    await dragThenLeave(page)
    await expect.poll(() => sent.length).toBe(1)
    await show(page)
    await drag(page, 40)
    // Fixed wait for a non-event: nothing more is sent while the first save is out.
    await page.waitForTimeout(1500)
    expect(sent).toHaveLength(1)
    // Let through late: the newer arrangement is sent after it, and is what is kept.
    answer(0, false)
    await expect.poll(() => sent.length).toBe(2)
    expect(sent[1]).not.toBe(sent[0])
    // Fixed wait for a non-event: nothing is sent after the newer arrangement.
    await page.waitForTimeout(1500)
    expect(sent).toHaveLength(2)
    expect(
      (mock.saved.layout as { positions: Record<string, { x: number }> }).positions[id].x,
    ).toBe(sent[1])
    await expect(word(page)).toHaveCount(0, { timeout: 6000 })
  })

  test("a save cut off as the page went says nothing, and is sent once more when it is shown again", async ({
    page,
  }) => {
    await open(page, "/map?system=system:stack:monitoring")
    await still(page)
    const { sent, answer } = await holdSaves(page, [0])
    await drag(page, 60)
    // Its save is on its way when the page goes, and is sent again as it goes.
    await expect.poll(() => sent.length).toBe(1)
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
    )
    await expect.poll(() => sent.length).toBe(2)
    expect(sent[1]).toBe(sent[0])
    // The one on its way fails, cut off by the page going: no failure is said, and nothing is
    // sent again while the page is away.
    answer(0, true)
    // Fixed wait for a non-event: no failure is said and nothing is sent while the page is away.
    await page.waitForTimeout(1500)
    await expect(word(page)).toHaveText("Saving")
    await expect(page.getByText("The map's layout could not be saved")).toHaveCount(0)
    expect(sent).toHaveLength(2)
    await show(page)
    await expect.poll(() => sent.length).toBe(3)
    expect(sent[2]).toBe(sent[0])
    await expect(word(page)).toHaveText("Saved")
  })

  test("a save on its way that lands after the page went is not sent again", async ({ page }) => {
    await open(page, "/map?system=system:stack:monitoring")
    await still(page)
    const { sent, answer } = await holdSaves(page, [0])
    await drag(page, 60)
    await expect.poll(() => sent.length).toBe(1)
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
    )
    await expect.poll(() => sent.length).toBe(2)
    answer(0, false)
    await expect(word(page)).toHaveText("Saved")
    await show(page)
    // Fixed wait for a non-event: nothing is sent again once the page is shown.
    await page.waitForTimeout(1500)
    expect(sent).toHaveLength(2)
  })

  test("a page shown again reads nothing again, and sends what it changes as it goes", async ({
    page,
  }) => {
    await open(page, "/map?system=system:stack:monitoring")
    await still(page)
    const { sent } = await holdSaves(page, [])
    let reads = 0
    page.on("request", (req) => {
      if (req.method() === "GET" && req.url().endsWith("/api/v1/map/layout")) reads++
    })
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
    )
    await show(page)
    // Its own part is all it writes, so what another canvas arranged meanwhile
    // needs no read first: a change, and the page goes, and it is sent as it goes.
    await drag(page, 60)
    await expect(word(page)).toHaveText("Saving")
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
    )
    await expect.poll(() => sent.length).toBe(1)
    expect(reads).toBe(0)
  })

  test("shown again with its save landed, the page sends what it changes as it goes", async ({
    page,
  }) => {
    await open(page, "/map?system=system:stack:monitoring")
    await still(page)
    const { sent, answer } = await holdSaves(page, [0])
    await drag(page, 60)
    await expect.poll(() => sent.length).toBe(1)
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
    )
    await expect.poll(() => sent.length).toBe(2)
    await show(page)
    // The save that was on its way lands: nothing waits.
    answer(0, false)
    await expect(word(page)).toHaveText("Saved")
    // A change, and the page goes, and it is sent as it goes.
    await drag(page, 40)
    await expect(word(page)).toHaveText("Saving")
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
    )
    await expect.poll(() => sent.length).toBeGreaterThanOrEqual(3)
  })

  test("a save that starts after the page went, and fails, says nothing until it is shown again", async ({
    page,
  }) => {
    await open(page, "/map?system=system:stack:monitoring")
    await still(page)
    const { sent, answer } = await holdSaves(page, [0, 2])
    // Refused when it comes: the save that starts once the page has gone.
    answer(2, true)
    await drag(page, 60)
    await expect.poll(() => sent.length).toBe(1)
    // A second change, whose save waits behind the first.
    await drag(page, 40)
    // Fixed wait for a non-event: the second save waits behind the first.
    await page.waitForTimeout(1200)
    expect(sent).toHaveLength(1)
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
    )
    await expect.poll(() => sent.length).toBe(2)
    // The first lands; the second starts while the page is away, and is refused.
    answer(0, false)
    await expect.poll(() => sent.length).toBe(3)
    // Fixed wait for a non-event: no failure is said for a save refused while the page is away.
    await page.waitForTimeout(500)
    await expect(word(page)).toHaveText("Saving")
    await expect(page.getByText("The map's layout could not be saved")).toHaveCount(0)
    await show(page)
    await expect.poll(() => sent.length).toBe(4)
    expect(sent[3]).toBe(sent[2])
    await expect(word(page)).toHaveText("Saved")
  })

  test("a page shown again keeps what the other map arranged while it was away", async ({
    page,
  }) => {
    const mock = await open(page, "/map?system=system:stack:monitoring")
    await still(page)
    const { sent, answer } = await holdSaves(page, [0])
    await dragThenLeave(page)
    await expect.poll(() => sent.length).toBe(1)
    answer(0, false)
    await expect
      .poll(() => (mock.saved.layout as { positions?: object } | null)?.positions)
      .toBeTruthy()
    // While the page was away, the databases map was arranged in another tab.
    const databases = {
      version: 2,
      positions: { "system:db:1/db:1": { x: 9, y: 9 } },
      frames: {},
      sections: {},
    }
    mock.saved.layout = { ...(mock.saved.layout as object), boards: { databases } }
    await show(page)
    await expect.poll(() => sent.length).toBe(2)
    await expect(word(page)).toHaveText("Saved")
    expect((mock.saved.layout as { boards?: { databases?: unknown } }).boards?.databases).toEqual(
      databases,
    )
  })

  /**
   * An arrangement over the 64 KiB a request kept alive may carry: three
   * thousand frames given a colour, of systems this server does not have (a
   * colour the page knows, or it drops them as it reads them).
   */
  function large() {
    const sections: Record<string, { tint: string }> = {}
    for (let i = 0; i < 3000; i++) sections[`system:gone:${i}`] = { tint: "green" }
    const layout = { version: 2, positions: {}, frames: {}, sections }
    expect(JSON.stringify({ layout }).length).toBeGreaterThan(64 * 1024)
    return layout
  }

  /** Every request the page sends to keep its arrangement, with its body's size. */
  function writes(page: Page) {
    const out: { method: string; size: number; body: Record<string, unknown> }[] = []
    page.on("request", (req) => {
      if (!req.url().includes("/api/v1/map/layout") || req.method() === "GET") return
      const text = req.postData() ?? ""
      out.push({
        method: req.method(),
        size: new TextEncoder().encode(text).length,
        body: JSON.parse(text),
      })
    })
    return out
  }

  test("a large arrangement changed as the page goes is sent as a patch of the change", async ({
    page,
  }) => {
    const before = large()
    const mock = await open(page, "/map?system=system:stack:monitoring", { layout: before })
    await still(page)
    const sent = writes(page)
    await dragThenLeave(page)
    await expect.poll(() => mock.saved.patches).toBe(1)
    // Its save was put off by the page going: the change went as a patch,
    // small enough for the browser to send, and nothing else was sent.
    expect(sent.map((one) => one.method)).toEqual(["PATCH"])
    expect(sent[0].size).toBeLessThan(1024)
    const patch = sent[0].body.patch as { positions: Record<string, { x: number }> }
    expect(Object.keys(patch.positions)).toEqual([id])
    const kept = mock.saved.layout as typeof before & {
      positions: Record<string, { x: number }>
    }
    expect(kept.positions[id].x).toBe(patch.positions[id].x)
    const gone = Object.keys(kept.sections).filter((s) => s.startsWith("system:gone:"))
    expect(gone).toHaveLength(3000)
    // Shown again, the whole part is sent once more, on a request of its own.
    await show(page)
    await expect.poll(() => mock.saved.puts).toBe(1)
    await expect(word(page)).toHaveText("Saved")
    expect((mock.saved.layout as typeof kept).positions[id].x).toBe(patch.positions[id].x)
  })

  test("the patch sent as a large page goes also undoes what a save still unanswered kept", async ({
    page,
  }) => {
    const mock = await open(page, "/map?system=system:stack:monitoring", { layout: large() })
    await still(page)
    const sent = writes(page)
    // Saves are kept as they come, and their answers held: the page cannot
    // tell whether the move below landed.
    let release!: () => void
    const released = new Promise<void>((done) => (release = done))
    await page.route("**/api/v1/map/layout*", async (route) => {
      const request = route.request()
      if (request.method() !== "PUT") return route.fallback()
      const board = new URL(request.url()).searchParams.get("board")
      mock.saved.layout = keptLayout(
        mock.saved.layout,
        board,
        (request.postDataJSON() as { layout: unknown }).layout,
      )
      await released
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" })
    })
    await drag(page, 60)
    await expect.poll(() => sent.length).toBe(1)
    expect(
      Object.keys((mock.saved.layout as { positions: Record<string, unknown> }).positions),
    ).toEqual([id])
    // Tidied up, and the page goes before that save is answered: the tidy
    // waits behind it.
    await page.getByRole("button", { name: /Tidy up/ }).click()
    await expect(word(page)).toHaveText("Saving")
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
    )
    await expect.poll(() => mock.saved.patches).toBe(1)
    expect(sent.map((one) => one.method)).toEqual(["PUT", "PATCH"])
    expect(sent[1].size).toBeLessThan(1024)
    // Patched over the move that landed unheard of, nothing is left placed.
    const positions = (mock.saved.layout as { positions?: Record<string, unknown> }).positions
    expect(Object.keys(positions ?? {})).toEqual([])
    release()
  })
})

test("two maps open side by side keep each other's arrangement", async ({ page }) => {
  const databases = {
    version: 2,
    positions: { "system:db:1/db:1": { x: 1, y: 1 } },
    frames: {},
    sections: {},
  }
  const mock = await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const puts: { board: string | null; body: Record<string, unknown> }[] = []
  page.on("request", (req) => {
    if (req.method() !== "PUT" || !req.url().includes("/api/v1/map/layout")) return
    const board = new URL(req.url()).searchParams.get("board")
    puts.push({ board, body: (req.postDataJSON() as { layout: Record<string, unknown> }).layout })
  })
  // The databases map, open in another tab since before this one read the
  // document, moves a box and keeps it.
  mock.saved.layout = { ...(mock.saved.layout as object | null), boards: { databases } }
  const id = "system:stack:monitoring/volume:prom-data"
  const from = await at(page, id)
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 60, from.y + from.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect(page.locator("[data-slot=map-saved]")).toHaveText("Saved")
  // The server map sent only its own part, and the other tab's move is kept.
  expect(puts.length).toBeGreaterThan(0)
  for (const put of puts) {
    expect(put.board).toBe("server")
    expect(put.body).not.toHaveProperty("boards")
  }
  const saved = mock.saved.layout as {
    positions: Record<string, unknown>
    boards: { databases: unknown }
  }
  expect(Object.keys(saved.positions)).toEqual([id])
  expect(saved.boards.databases).toEqual(databases)
})

test("the canvas's letters still work from a button beside it", async ({ page }) => {
  await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  // A system in the rail is a button: i hides the inspector from it, as from the canvas.
  await railRow(page, "system:stack:data").focus()
  await page.keyboard.press("i")
  await expect(inspector(page)).toHaveCount(0)
  await page.keyboard.press("i")
  await expect(inspector(page)).toBeVisible()
})

test("ArrowDown on a frame's menu button opens the menu and leaves the canvas", async ({
  page,
}) => {
  const mock = await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  const before = await view(page)
  const head = frame(page, s).locator(".map-frame-grip")
  await head.hover()
  const trigger = head.getByRole("button", { name: /frame$|More actions/ })
  await trigger.focus()
  await page.keyboard.press("ArrowDown")
  await expect(page.getByRole("menu")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)
  expect(await view(page)).toEqual(before)
  // Fixed wait for a non-event: a menu opened and closed saves nothing.
  await page.waitForTimeout(1200)
  expect(mock.saved.puts).toBe(0)
})

test("Tidy up's Undo gives the sizes back and keeps a fold given since", async ({ page }) => {
  const mock = await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  await frame(page, s).locator(".map-frame-grip").click()
  const sizes = inspector(page).getByRole("group", { name: "Size monitoring" })
  await sizes.getByRole("button", { name: "Make monitoring wider" }).click()
  const sections = () =>
    (
      mock.saved.layout as {
        sections?: Record<string, { rect?: unknown; folded?: boolean }>
      } | null
    )?.sections?.[s]
  await expect.poll(() => sections()?.rect).toBeTruthy()
  const rect = sections()!.rect

  await page.getByRole("button", { name: /Tidy up/ }).click()
  // A fold given while the toast is up, by the head's own button: one press, so the toast,
  // which goes in a few seconds, is still there for its Undo.
  await frame(page, s).locator(".map-frame-grip").hover()
  await page.getByRole("button", { name: "Fold monitoring" }).click()
  await expect(frame(page, s).locator(".map-frame")).toHaveAttribute("data-folded", "")
  await page.getByRole("button", { name: "Undo" }).click()
  await expect.poll(() => sections()).toEqual({ rect, folded: true })
})

test("a save that fails says so on the canvas, and the next change is kept", async ({ page }) => {
  await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const word = page.locator("[data-slot=map-saved]")
  let fail = true
  await page.route("**/api/v1/map/layout*", async (route) => {
    if (route.request().method() === "PUT" && fail) {
      return route.fulfill({ status: 500, body: JSON.stringify({ error: "disk full" }) })
    }
    await route.fallback()
  })
  const id = "system:stack:monitoring/volume:prom-data"
  const drag = async (dx: number) => {
    const from = await at(page, id)
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2 + dx, from.y + from.height / 2, { steps: 5 })
    await page.mouse.up()
  }
  await drag(40)
  await expect(word).toHaveText("Not saved")
  fail = false
  await drag(40)
  await expect(word).toHaveText("Saved")
})

/**
 * Slides the canvas by a drag on ground: a point clear of every box, every
 * stack, every frame's head and edge handles, and the controls floating over
 * the canvas. A frame's own ground slides it as open canvas does.
 */
async function slide(page: Page) {
  const c = (await page.locator("[data-slot=server-map]").boundingBox())!
  const taken = await page
    .locator(
      [
        ".react-flow__node:not(.react-flow__node-systemFrame)",
        ".map-frame-grip",
        ".map-frame-edge",
        "[data-slot=server-map] button",
      ].join(", "),
    )
    .evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect()
        return { x: r.x - 16, y: r.y - 16, width: r.width + 32, height: r.height + 32 }
      }),
    )
  const free = (x: number, y: number) =>
    taken.every((r) => x < r.x || x > r.x + r.width || y < r.y || y > r.y + r.height)
  const before = await view(page)
  for (let y = c.y + 60; y < c.y + c.height - 60; y += 20) {
    for (let x = c.x + 60; x < c.x + c.width - 60; x += 20) {
      if (!free(x, y) || !free(x - 60, y - 30)) continue
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x - 60, y - 30, { steps: 5 })
      await page.mouse.up()
      // It slid: a drag that did nothing would say nothing too.
      await expect.poll(async () => (await view(page)).x).not.toBe(before.x)
      return
    }
  }
  throw new Error("no open ground on the canvas to slide it by")
}

test("the canvas says the arrangement was kept, and says nothing for a slide", async ({ page }) => {
  await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const word = page.locator("[data-slot=map-saved]")
  // A slide of the canvas is kept too, but is not something the reader made.
  await slide(page)
  // Fixed wait for a non-event: a slide of the canvas says nothing.
  await page.waitForTimeout(1200)
  await expect(word).toHaveCount(0)

  const id = "system:stack:monitoring/volume:prom-data"
  const from = await at(page, id)
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 60, from.y + from.height / 2 + 30, { steps: 5 })
  await page.mouse.up()
  await expect(word).toHaveText("Saving")
  await expect(word).toHaveText("Saved")
  // A slide while it says so is kept without a word: through the slide and the save of it,
  // the canvas never says "Saving" (watched in the page, so a slow slide misses nothing).
  await page.evaluate(() => {
    const w = window as unknown as { said: string[] }
    w.said = []
    new MutationObserver(() =>
      w.said.push(document.querySelector("[data-slot=map-saved]")?.textContent ?? ""),
    ).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  await slide(page)
  // Fixed wait for a non-event: a slide never says "Saving".
  await page.waitForTimeout(1500)
  const said = await page.evaluate(() => (window as unknown as { said: string[] }).said)
  expect(said).not.toContain("Saving")

  // A change whose save is slow says "Saving" until that save lands, for
  // longer than the "Saved" before it was to stay.
  await page.route("**/api/v1/map/layout*", async (route) => {
    if (route.request().method() === "PUT") await new Promise((done) => setTimeout(done, 4000))
    await route.fallback()
  })
  const again = await at(page, id)
  await page.mouse.move(again.x + again.width / 2, again.y + again.height / 2)
  await page.mouse.down()
  await page.mouse.move(again.x + again.width / 2 + 40, again.y + again.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect(word).toHaveText("Saving")
  // Fixed wait for a non-event: "Saving" stays until the slow save lands.
  await page.waitForTimeout(3000)
  await expect(word).toHaveText("Saving")
  await expect(word).toHaveText("Saved", { timeout: 8000 })
  // Gone again a moment later.
  await expect(word).toHaveCount(0, { timeout: 6000 })
})

// The frame's head (review of #652).

/** A colour as the page draws it, laid over `under` first when it is see-through. */
async function drawn(page: Page, colour: string, under = "rgb(0, 0, 0)") {
  return page.evaluate(
    ([colour, under]) => {
      const probe = document.createElement("canvas").getContext("2d")!
      probe.fillStyle = under
      probe.fillRect(0, 0, 1, 1)
      probe.fillStyle = colour
      probe.fillRect(0, 0, 1, 1)
      return [...probe.getImageData(0, 0, 1, 1).data.slice(0, 3)]
    },
    [colour, under],
  )
}

/** WCAG contrast between two drawn colours. */
function ratio(a: number[], b: number[]) {
  const lum = (rgb: number[]) => {
    const [r, g, bl] = rgb.map((c) => {
      const s = c / 255
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [x, y] = [lum(a), lum(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

test("the keyboard stays on a frame's menu through a shape and a Reset", async ({ page }) => {
  // A folder's head was in a fragment and every other outline's in a box:
  // choosing a shape drew the head anew and dropped the keyboard on the page.
  await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  const look = frame(page, s).locator(".map-frame")
  const more = frame(page, s).getByRole("button", { name: "More actions for monitoring" })
  await more.focus()
  await page.keyboard.press("Enter")
  const menu = page.getByRole("menu")
  await expect(menu).toBeVisible()
  await page.keyboard.type("s")
  await expect(menu.getByRole("menuitem", { name: "Shape" })).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(page.getByRole("menuitemcheckbox", { name: "Card" })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(look).toHaveAttribute("data-shape", "card")
  await expect(more).toBeFocused()

  await page.keyboard.press("Enter")
  await expect(menu).toBeVisible()
  await page.keyboard.type("r")
  await expect(menu.getByRole("menuitem", { name: "Reset" })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(look).toHaveAttribute("data-shape", "folder")
  await expect(more).toBeFocused()
})

test("the system being read stands out on its edge, and nothing in it moves", async ({ page }) => {
  await open(page, "/map")
  await page.getByRole("button", { name: "All", exact: true }).click()
  await still(page)
  // Two stacks, each a green folder: one chosen, one at rest.
  const s = "system:stack:monitoring"
  const other = "system:stack:data"
  const head = frame(page, s).locator(".map-frame-head")
  const inside = async () => {
    const [h, f] = [(await head.boundingBox())!, await at(page, `frame:${s}`)]
    return { x: h.x - f.x, y: h.y - f.y, width: h.width, height: h.height }
  }
  const before = await inside()
  await frame(page, s).locator(".map-frame-grip").click()
  await expect(frame(page, s).locator(".map-frame")).toHaveAttribute("data-chosen", "")
  await expect(frame(page, other).locator(".map-frame")).not.toHaveAttribute("data-chosen", "")
  const edge = (system: string) =>
    frame(page, system)
      .locator(".map-frame-box")
      .first()
      .evaluate((el) => ({
        colour: getComputedStyle(el).borderTopColor,
        shadow: getComputedStyle(el).boxShadow,
        width: getComputedStyle(el).borderTopWidth,
      }))
  const ground = await frame(page, other)
    .locator(".map-frame-ground")
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor)
  const [chosen, resting] = [await edge(s), await edge(other)]
  const apart = ratio(
    await drawn(page, chosen.colour, ground),
    await drawn(page, resting.colour, ground),
  )
  // It was the pale --rule-brand: 1.0 to 1.3:1 against a coloured edge at rest.
  expect(apart).toBeGreaterThan(3)
  expect(chosen.shadow).not.toBe("none")
  expect(resting.shadow).toBe("none")
  // A ring outside the edge, not a wider edge: the head stands where it stood.
  expect(chosen.width).toBe(resting.width)
  const after = await inside()
  for (const key of ["x", "y", "width", "height"] as const) {
    expect(after[key]).toBeCloseTo(before[key], 0)
  }
})

test("a folded head fits its 64px frame in every shape", async ({ page }) => {
  await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  await frame(page, s).locator(".map-frame-grip").hover()
  await page.getByRole("button", { name: "Fold monitoring" }).click()
  await expect(frame(page, s).locator(".map-frame")).toHaveAttribute("data-folded", "")
  for (const shape of ["Folder", "Card", "Window", "Outline"]) {
    if (shape !== "Folder") {
      const menu = await frameMenu(page, s)
      await menu.getByRole("menuitem", { name: "Shape" }).hover()
      await page.getByRole("menuitemcheckbox", { name: shape }).click()
      await expect(frame(page, s).locator(".map-frame")).toHaveAttribute(
        "data-shape",
        shape.toLowerCase(),
      )
    }
    await still(page)
    const zoom = (await view(page)).zoom
    const f = await at(page, `frame:${s}`)
    const box = (await frame(page, s).locator(".map-frame-box").first().boundingBox())!
    const head = (await frame(page, s).locator(".map-frame-head").boundingBox())!
    // The drawn frame is the node, and the head is inside its edge: a folded
    // folder's tab spilled 2px under it, a folded card's head was cut 2px short.
    expect(Math.round(f.height / zoom), shape).toBe(64)
    expect(Math.abs(box.y - f.y) / zoom, shape).toBeLessThan(0.5)
    expect(Math.abs(box.height - f.height) / zoom, shape).toBeLessThan(0.5)
    expect(head.y, shape).toBeGreaterThanOrEqual(box.y)
    expect(head.y + head.height, shape).toBeLessThanOrEqual(box.y + box.height + 0.5)
    expect(Math.abs(head.height / zoom - 62), shape).toBeLessThan(0.5)
  }
})

test("a folder is sized from the edges it draws, not from the canvas beside its tab", async ({
  page,
}) => {
  await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  const f = await at(page, `frame:${s}`)
  const zoom = (await view(page)).zoom
  const tab = (await frame(page, s).locator(".map-frame-tab").boundingBox())!
  const grips = frame(page, s).locator(".map-frame-edge")
  const grip = async (edge: string, nth = 0) =>
    (await grips
      .and(page.locator(`[data-edge="${edge}"]`))
      .nth(nth)
      .boundingBox())!
  // The tab is narrower than the frame, so the body's top shows beside it.
  expect(f.x + f.width - (tab.x + tab.width)).toBeGreaterThan(24 * zoom)
  const bodyTop = tab.y + 63 * zoom
  // The top along the tab, its corner the tab's corner.
  const [top, beside] = [await grip("n", 0), await grip("n", 1)]
  expect(top.x + top.width).toBeLessThanOrEqual(tab.x + tab.width)
  expect(Math.abs(top.y + top.height / 2 - tab.y)).toBeLessThan(2)
  const nw = await grip("nw")
  expect(Math.abs(nw.y + 6 * zoom - tab.y)).toBeLessThan(2)
  // The top right, the right and the top beside the tab are the body's.
  const ne = await grip("ne")
  expect(Math.abs(ne.y + 6 * zoom - bodyTop)).toBeLessThan(2)
  expect(Math.abs(ne.x + ne.width - 6 * zoom - (f.x + f.width))).toBeLessThan(2)
  const e = await grip("e")
  expect(e.y).toBeGreaterThan(bodyTop)
  expect(Math.abs(beside.y + beside.height / 2 - bodyTop)).toBeLessThan(2)
  expect(Math.abs(beside.x - (tab.x + tab.width))).toBeLessThan(2)
  // Beside the tab is open canvas: nothing of the frame takes the pointer there.
  const drawnThere = await page.evaluate(
    ([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest(".react-flow__node")),
    [f.x + f.width - 4, f.y + 8],
  )
  expect(drawnThere).toBe(false)
})

test("a frame's menu says one word a verb, and marks its kind's own colour and shape", async ({
  page,
}) => {
  const mock = await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  let menu = await frameMenu(page, s)
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Fold",
    "Colour",
    "Shape",
    "Autosize",
    "Reset",
  ])
  await menu.getByRole("menuitem", { name: "Colour" }).hover()
  const colours = page.getByRole("menuitemcheckbox")
  await expect(colours).toHaveText([
    "Blue",
    "Cyan",
    "Green (default)",
    "Violet",
    "Pink",
    "Amber",
    "Red",
    "Slate",
  ])
  await expect(page.getByRole("menuitemcheckbox", { name: "Green (default)" })).toHaveAttribute(
    "aria-checked",
    "true",
  )
  await page.getByRole("menuitemcheckbox", { name: "Red" }).click()
  await expect
    .poll(() => (mock.saved.layout as { sections?: Record<string, object> } | null)?.sections?.[s])
    .toEqual({ tint: "red" })
  // Its own colour again forgets the choice rather than writing green down.
  menu = await frameMenu(page, s)
  await menu.getByRole("menuitem", { name: "Colour" }).hover()
  await page.getByRole("menuitemcheckbox", { name: "Green (default)" }).click()
  await expect(frame(page, s).locator(".map-frame")).toHaveAttribute("data-map-tint", "green")
  await expect
    .poll(() => (mock.saved.layout as { sections?: Record<string, object> } | null)?.sections?.[s])
    .toBeUndefined()

  menu = await frameMenu(page, s)
  await menu.getByRole("menuitem", { name: "Shape" }).hover()
  await expect(page.getByRole("menuitemcheckbox")).toHaveText([
    "Card",
    "Folder (default)",
    "Window",
    "Outline",
  ])
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")

  // What nothing claims has no colour of its own: its list starts with none.
  await page.goto("/map?system=system:loose")
  await still(page)
  menu = await frameMenu(page, "system:loose")
  await menu.getByRole("menuitem", { name: "Colour" }).hover()
  await expect(page.getByRole("menuitemcheckbox").first()).toHaveText("None (default)")
  await expect(page.getByRole("menuitemcheckbox", { name: "None (default)" })).toHaveAttribute(
    "aria-checked",
    "true",
  )
  await expect(page.getByRole("menuitemcheckbox")).toHaveCount(9)
})

test("a frame's buttons are drawn at rest, quiet, and its drag hint is not over them", async ({
  page,
}) => {
  await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const s = "system:stack:monitoring"
  await page.mouse.move(0, 0)
  const fold = frame(page, s).getByRole("button", { name: "Fold monitoring" })
  // Hidden, they kept their width empty: now they are drawn, and only quiet.
  await expect(fold).toBeVisible()
  const glyph = () => fold.locator("svg").evaluate((el) => getComputedStyle(el).opacity)
  await expect.poll(glyph).toBe("0.55")
  await frame(page, s)
    .locator(".map-frame-grip")
    .hover({ position: { x: 40, y: 20 } })
  await expect.poll(glyph).toBe("1")
  // The hint is the head's, said where a drag carries it from.
  const hint = frame(page, s).locator('[title="Drag to move this system"]')
  await expect(hint).toHaveCount(1)
  await expect(hint.getByRole("button")).toHaveCount(0)
  await expect(frame(page, s).locator(".map-frame-grip")).not.toHaveAttribute("title")
})

test("the save word is said aloud only where it lands", async ({ page }) => {
  await open(page, "/map?system=system:stack:monitoring")
  await still(page)
  const word = page.locator("[data-slot=map-saved]")
  // The canvas's own polite region, beside the drawn word.
  const said = page.locator('[data-slot=server-map] > div > [aria-live="polite"]')
  await page.route("**/api/v1/map/layout*", async (route) => {
    if (route.request().method() === "PUT") await new Promise((done) => setTimeout(done, 1500))
    await route.fallback()
  })
  const id = "system:stack:monitoring/volume:prom-data"
  const from = await at(page, id)
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 60, from.y + from.height / 2 + 30, { steps: 5 })
  await page.mouse.up()
  await expect(word).toHaveText("Saving")
  await expect(word).not.toHaveAttribute("aria-hidden")
  await expect(said).toHaveText("")
  await expect(word).toHaveText("Saved", { timeout: 8000 })
  await expect(said).toHaveText("Saved")
  // Drawn and said would be read twice.
  await expect(word).toHaveAttribute("aria-hidden", "true")
  await expect(word).not.toHaveAttribute("title")
})
