import { expect, test, type Page } from "@playwright/test"
import { ALL, EDGE_IMAGE, mockContainers } from "./docker-containers-fixture"
import { dockerStats } from "./docker-fixture"
import { expectPressBox } from "./press-box"
import { risen } from "./risen"
import { expectInventoryFacts, expectInventoryFilters } from "./docker-inventory"

/**
 * The Containers page as the list it is since 30 Nov 2026: no band over it
 * and no frame round it, its heading held to the top of the sheet, each
 * container named with who it belongs to, the list cut into those owners on
 * request, and containers chosen and acted on together. The host is
 * `docker-containers-fixture`'s.
 */

const rows = (page: Page) => page.locator("[role=row][data-workspace-item]")
const row = (page: Page, name: string) => page.locator(`[role=row][data-workspace-name="${name}"]`)
const bar = (page: Page) => page.getByRole("region", { name: "Chosen containers" })

test.describe("narrow container inventory", () => {
  test.use({ viewport: { width: 320, height: 760 }, hasTouch: true })
  test("the facts use the whole row and both filters are within reach", async ({ page }) => {
    await mockContainers(page)
    await page.goto("/docker/containers")
    const items = page.locator("[data-slot=container-list] [data-workspace-item]")
    await expect(items).toHaveCount(ALL.length)
    await expectInventoryFacts(items)
    await expectInventoryFilters(items, "All containers", "Project: every project", "Stopped", 2)
  })
})

test("the owner filter and container name each have a full mouse target", async ({ page }) => {
  await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")
  const name = "monitoring-uptime-kuma"
  const item = row(page, name)
  await expectPressBox(item.getByRole("button", { name, exact: true }), 24)
  await expectPressBox(item.getByRole("button", { name: /only the monitoring stack/ }), 24)
})

test.describe("on a touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  for (const [width, height] of [
    [390, 844],
    [844, 390],
    [1440, 900],
  ]) {
    test(`container and owner have separate touch targets at ${width}px`, async ({ page }) => {
      const { listing, ghosts } = await holdContainers(page, width, height)
      const before = await ghosts.first().evaluate((el) => el.getBoundingClientRect().height)
      listing()
      const list = page.locator("[data-slot=container-list] [data-workspace-item]")
      await expect(list).toHaveCount(ALL.length)
      await risen(page)
      expect(
        await list.evaluateAll((all) => [
          ...new Set(all.map((el) => el.getBoundingClientRect().height)),
        ]),
      ).toEqual([before])
      const container = page.locator('[data-workspace-name="monitoring-uptime-kuma"]')
      await container.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
      const name = container.getByRole("button", { name: "monitoring-uptime-kuma", exact: true })
      const owner = container.getByRole("button", { name: /only the monitoring stack/ })
      await expectPressBox(name)
      await expectPressBox(owner)
      await owner.tap({ position: { x: 12, y: 2 } })
      await expect(list).toHaveCount(ALL.filter((c) => c.composeStack === "monitoring").length)
      await expect(name).toBeVisible()
      await expect(page).toHaveURL(/\/docker\/containers(?:\?|$)/)
    })
  }

  test("the command menu and port count each have a full touch target", async ({ page }) => {
    await mockContainers(page)
    await page.goto("/docker/containers")
    const web = page.locator('li[data-workspace-name="shop-web"]')
    const commands = web.getByRole("button", { name: "More actions for shop-web" })
    const ports = web.getByRole("button", { name: "+1 more published port" })
    await expect(web.getByText("443 → 443")).toBeVisible()
    await expect(ports).toHaveText("+1")
    await web.evaluate((row) => row.scrollIntoView({ block: "center", behavior: "instant" }))
    await expectPressBox(commands)
    await expectPressBox(ports)
    await ports.tap()
    const more = page.getByRole("dialog", { name: "+1 more published port" })
    await expect(more.getByText("80 → 80")).toBeVisible()
    await expect(page).toHaveURL(/\/docker\/containers$/)
  })
})

test("the page is the list: no band over it, no frame round it", async ({ page }) => {
  await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")

  await expect(rows(page)).toHaveCount(ALL.length)
  await expect(page.locator("[data-slot=bar-reading]")).toHaveCount(0)
  await expect(page.locator("[data-slot=panel][data-framed]")).toHaveCount(0)
  await expect(page.getByRole("table", { name: "Containers" })).toBeVisible()
  for (const name of ["Container", "State", "CPU", "Memory", "Ports"]) {
    await expect(page.getByRole("columnheader", { name, exact: true })).toBeVisible()
  }
  // Below 2xl there is no room for Network, so it is not a heading either.
  await expect(page.getByRole("columnheader", { name: "Network" })).toBeHidden()
})

test("a deployment's containers are named by the project, not the digest they run", async ({
  page,
}) => {
  await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")

  const single = row(page, "jd-e110-r7")
  await expect(single).toContainText("status-page")
  await expect(single).toContainText("release 7")
  await expect(single).not.toContainText("sha256")
  const web = row(page, "jd-e111-web-1")
  await expect(web).toContainText("shop-stack")
  await expect(web).toContainText("web")
  await expect(web).toContainText("registry.gitlab.com/acme/shop:2.4.0")

  // A search finds them by the project's name too.
  await page.getByPlaceholder("Name, image or project").fill("shop-stack")
  await expect(rows(page)).toHaveCount(2)
})

test("without the fleet, a deployment keeps its compose name or says its environment", async ({
  page,
}) => {
  await mockContainers(page, { fleet: false })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")

  await expect(row(page, "jd-e110-r7")).toContainText("Environment 110")
  await expect(row(page, "jd-e111-db-1")).toContainText("jd-e111")
})

test("the project menu narrows to one owner, and a row's owner does the same", async ({ page }) => {
  await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")

  await page.getByRole("button", { name: "Project: every project" }).click()
  const menu = page.getByRole("menu")
  for (const head of ["Deployments", "Compose projects", "This dashboard", "No project"]) {
    await expect(menu.getByRole("group", { name: head })).toBeVisible()
  }
  await expect(menu.getByRole("group", { name: "Deployments" })).toContainText("shop-stack")
  await menu.getByRole("menuitemradio", { name: /^shop-stack/ }).click()
  await expect(rows(page)).toHaveCount(2)
  // The trigger keeps the chosen face, but it is a menu button, not a toggle:
  // the chosen project is in its name.
  const trigger = page.getByRole("button", { name: "Project: shop-stack" })
  await expect(trigger).toHaveAttribute("data-selected", "true")
  await expect(trigger).toHaveAttribute("aria-haspopup", "menu")
  await expect(trigger).not.toHaveAttribute("aria-pressed", /.*/)

  // Clear is an action, not a filter that is on.
  const clear = page.getByRole("button", { name: "Clear every filter" })
  await expect(clear).not.toHaveAttribute("aria-pressed", /.*/)
  await expect(clear).not.toHaveAttribute("data-selected", /.*/)
  await expect(page.getByText(`2 of ${ALL.length} shown`)).toBeVisible()
  await clear.click()
  await expect(page.getByText(/ of \d+ shown$/)).toHaveCount(0)
  await expect(rows(page)).toHaveCount(ALL.length)
  await row(page, "jd-e110-r7")
    .getByRole("button", { name: "Only the status-page deployment" })
    .click()
  await expect(rows(page)).toHaveCount(1)
})

test("By project cuts the list into its owners, each heading its rows", async ({ page }) => {
  await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")

  await page.getByRole("radio", { name: "By project" }).click()
  const groups = page
    .getByRole("table", { name: "Containers" })
    .locator("[role=rowgroup][aria-label]")
  // Deployments, then compose projects, the dashboard, and the rest, each by name.
  await expect
    .poll(() => groups.evaluateAll((all) => all.map((g) => g.getAttribute("aria-label"))))
    .toEqual([
      "shop-stack",
      "status-page",
      "automation",
      "monitoring",
      "shop",
      "Just Dashboard",
      "Standalone",
    ])
  // Uptime Kuma fails its health check; the worker was stopped, which is not trouble.
  await expect(page.getByRole("rowgroup", { name: "monitoring" })).toContainText(
    "4 of 4 containers running · 1 failing",
  )
  await expect(page.getByRole("rowgroup", { name: "shop", exact: true })).toContainText(
    "4 of 5 containers running",
  )
  await expect(
    page.getByRole("rowgroup", { name: "status-page" }).getByRole("link", { name: "status-page" }),
  ).toHaveAttribute("href", "/deploy/10")
  // A group's head is one cell across every column (the box, five readings
  // and the verbs at 1440), so a reader does not file the group's name under
  // the first column's heading.
  const head = page.getByRole("rowgroup", { name: "shop", exact: true }).getByRole("row").first()
  await expect(head.getByRole("cell")).toHaveAttribute("aria-colspan", "7")
  // The view is kept for the session.
  await page.reload()
  await expect(page.getByRole("radio", { name: "By project" })).toBeChecked()

  // Below xl the groups are sections, each headed at the level under the
  // page's title (below md, a phone, the list is not cut at all).
  await page.setViewportSize({ width: 1024, height: 900 })
  const shop = page
    .locator("h2")
    .filter({ has: page.getByRole("link", { name: "shop", exact: true }) })
  await expect(shop).toBeVisible()
  await expect(shop).toContainText("Compose project")
  // Its count at the head's far end, as every section head's is.
  const ends = await shop.evaluate((head) => {
    const count = [...head.querySelectorAll("span")].find((el) =>
      /containers? running/.test(el.textContent ?? ""),
    )!
    return [head.getBoundingClientRect().right, count.getBoundingClientRect().right]
  })
  expect(Math.abs(ends[0] - ends[1])).toBeLessThan(16)
  await expect(page.locator("[data-slot=container-list] h3")).toHaveCount(0)
  // Reached by its h2, the group is no landmark of its own: twenty projects
  // were twenty regions beside the page's.
  await expect(page.locator("[data-slot=container-list]").getByRole("region")).toHaveCount(0)
})

test("chosen containers stop together, and the dashboard's own are left out", async ({ page }) => {
  const mocks = await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)

  await page.getByRole("checkbox", { name: "Choose every container shown" }).click()
  await expect(bar(page)).toContainText(`${ALL.length} containers chosen`)
  await expect(bar(page)).toContainText("The dashboard's own container is skipped")
  // Every row shows it is chosen, by its box and its fill. A table's rows
  // carry no aria-selected, which ARIA gives only to a grid's.
  await expect(row(page, "shop-web").getByRole("checkbox")).toBeChecked()
  await expect(row(page, "shop-web")).toHaveAttribute("data-chosen", "true")
  await expect(row(page, "shop-web")).not.toHaveAttribute("aria-selected", /.*/)

  const running = ALL.filter((c) => c.state === "running" && c.composeStack !== "just-dashboard")
  const stop = bar(page).getByRole("button", {
    name: `Stop ${running.length} containers`,
    exact: true,
  })
  await stop.click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText(`Stop ${running.length} containers`)
  await expect(dialog).toContainText("left out: just-dashboard-backend-1")
  await dialog.getByRole("button", { name: `Stop ${running.length}` }).click()

  await expect.poll(() => mocks.actions.length).toBe(running.length)
  expect(mocks.actions).not.toContain("just-dashboard-backend-1/stop")
  expect(mocks.actions).not.toContain("mailhog/stop")
  // Nothing failed, so nothing stays chosen.
  await expect(bar(page)).toHaveCount(0)
})

test("Start reaches only what is stopped, and asks nothing", async ({ page }) => {
  const mocks = await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")

  await page.getByRole("checkbox", { name: "Choose mailhog" }).click()
  await page.getByRole("checkbox", { name: "Choose shop-web" }).click()
  await expect(bar(page)).toContainText("2 containers chosen")
  await bar(page).getByRole("button", { name: "Start 1 container", exact: true }).click()
  await expect.poll(() => mocks.actions).toEqual(["mailhog/start"])
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("Remove reaches every chosen container but the dashboard's own", async ({ page }) => {
  const mocks = await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")

  await page.getByRole("checkbox", { name: "Choose mailhog" }).click()
  await page.getByRole("checkbox", { name: "Choose just-dashboard-backend-1" }).click()
  await bar(page).getByRole("button", { name: "Remove 1 container", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("cannot be undone")
  await dialog.getByRole("button", { name: "Remove 1" }).click()
  await expect.poll(() => mocks.actions).toEqual(["mailhog/remove"])
})

test("Escape lets go of what is chosen before it lets go of a filter", async ({ page }) => {
  await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")

  await page.getByPlaceholder("Name, image or project").fill("shop")
  await page.getByRole("checkbox", { name: "Choose shop-web" }).click()
  await expect(bar(page)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(bar(page)).toHaveCount(0)
  await expect(page.getByPlaceholder("Name, image or project")).toHaveValue("shop")
})

test("the heading holds to the top of the sheet as the list scrolls", async ({ page }) => {
  await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 640 })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)

  const sheet = page.locator("[data-workspace-shell-scroll]")
  await sheet.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
  const heading = page.getByRole("columnheader", { name: "Container", exact: true })
  const top = await sheet.evaluate((el) => el.getBoundingClientRect().top)
  const offset = async () => Math.round((await heading.boundingBox())!.y - top)
  // Held at the sheet's top, not scrolled away above it: a heading that does
  // not stick ends far above the top, which "less than 12" alone let pass.
  await expect.poll(offset).toBeGreaterThanOrEqual(0)
  expect(await offset()).toBeLessThan(12)
  // And the rows go under it: a row is behind the heading's last line of
  // pixels, and the heading is what is drawn there. A row scrolled away above
  // the sheet starts above the heading's foot too, so that alone proves nothing.
  const under = await heading.evaluate((el) => {
    const head = el.closest("[role=row]")!.getBoundingClientRect()
    const y = head.bottom - 2
    const behind = [...document.querySelectorAll("[role=row][data-workspace-item]")].some((row) => {
      const box = row.getBoundingClientRect()
      return box.top < y && box.bottom > y
    })
    const drawn = document.elementFromPoint(head.left + head.width / 2, y)
    return { behind, onTop: el.closest("[role=rowgroup]")!.contains(drawn) }
  })
  expect(under).toEqual({ behind: true, onTop: true })
})

test("a name reached going up stops below the heading, not under it", async ({ page }) => {
  await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 640 })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)

  const sheet = page.locator("[data-workspace-shell-scroll]")
  await sheet.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
  // The first row's name, scrolled to from below as a Shift+Tab or ↑ does.
  const name = rows(page).first().locator("[data-workspace-primary]")
  await name.evaluate((el) => el.scrollIntoView({ block: "nearest" }))
  const heading = page.getByRole("columnheader", { name: "Container", exact: true })
  const foot = await heading.evaluate(
    (el) => el.closest("[role=row]")!.getBoundingClientRect().bottom,
  )
  await expect.poll(async () => (await name.boundingBox())!.y).toBeGreaterThanOrEqual(foot)

  // A group's head holds two stops of its own, its box and its link, which
  // Shift+Tab reaches though ↑ and ↓ pass them by.
  await page.getByRole("radio", { name: "By project" }).click()
  const link = page
    .getByRole("rowgroup", { name: "shop", exact: true })
    .getByRole("link", { name: "shop", exact: true })
  await expect(link).toBeVisible()
  await sheet.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
  await link.evaluate((el) => el.scrollIntoView({ block: "nearest" }))
  await expect.poll(async () => (await link.boundingBox())!.y).toBeGreaterThanOrEqual(foot)
})

test("a press anywhere in a row's box column chooses it, and opens nothing", async ({ page }) => {
  await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)

  const web = row(page, "shop-web")
  await web.scrollIntoViewIfNeeded()
  const box = (await web.getByRole("checkbox").boundingBox())!
  const line = (await web.boundingBox())!
  // Just off the box: to its left in the row's inset, and below it near the
  // row's foot, where the 24px press box under a mouse does not reach.
  await page.mouse.click(line.x + 4, box.y + box.height / 2)
  await expect(web.getByRole("checkbox")).toBeChecked()
  await page.mouse.click(box.x + box.width / 2, line.y + line.height - 3)
  await expect(web.getByRole("checkbox")).not.toBeChecked()
  await expect(page).toHaveURL(/\/docker\/containers$/)

  // The box over the list says some are chosen with a minus, not the tick
  // it says every one with.
  await web.getByRole("checkbox").click()
  const every = page.getByRole("checkbox", { name: "Choose every container shown" })
  await expect(every).toHaveAttribute("aria-checked", "mixed")
  await expect(every.locator("[data-mark=mixed]")).toBeVisible()
  await expect(every.locator("[data-mark=check]")).toBeHidden()
  await every.click()
  await expect(every).toHaveAttribute("aria-checked", "true")
  await expect(every.locator("[data-mark=check]")).toBeVisible()
  await expect(every.locator("[data-mark=mixed]")).toBeHidden()
})

test("a CPU limit is said in words, not only in a colour", async ({ page }) => {
  await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")

  // 1.9 of its 2 cores, amber with the limit under the figure as memory's is.
  const edge = row(page, "edge-proxy")
  await expect(edge.getByText("1.9 cores", { exact: true })).toHaveClass(/text-warning/)
  await expect(edge.getByText("of 2 cores", { exact: true })).toBeVisible()
  await expect(row(page, "shop-web").getByText(/^of \d/)).toHaveCount(0)

  await page.setViewportSize({ width: 390, height: 844 })
  const narrow = page.locator('[data-workspace-name="edge-proxy"]')
  await expect(narrow.getByText("1.9 of 2 cores", { exact: true })).toHaveClass(/text-warning/)
})

test("an idle container keeps its limit in the title and reads as idle at either width", async ({
  page,
}) => {
  await mockContainers(page)
  const history: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/docker/containers/stats/history"))
      history.push(request.url())
  })
  // Portainer held to two cores, and using next to none of them.
  const limited = ALL.map((c) => (c.name === "portainer" ? { ...c, cpuLimit: 2 } : c))
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "containers", data: limited, ts: 0 }))
    ws.send(JSON.stringify({ type: "stats", data: dockerStats(), ts: 0 }))
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")

  const portainer = row(page, "portainer")
  await expect(portainer.getByText("idle", { exact: true })).toBeVisible()
  await expect(portainer.getByTitle(/of its 2 cores$/)).toBeVisible()
  await expect(portainer.getByRole("img", { name: "CPU over the last hour" })).toHaveCount(0)
  expect(history).toEqual([])
  await expect(portainer.getByText(/^of \d/)).toHaveCount(0)

  await page.setViewportSize({ width: 390, height: 844 })
  const narrow = page.locator('[data-workspace-name="portainer"]')
  await expect(narrow.getByText("idle", { exact: true })).toBeVisible()
  await expect(narrow).not.toContainText("of 2 cores")
})

for (const [width, height] of [
  [1280, 900],
  [1440, 900],
  [1920, 1080],
  [390, 844],
]) {
  test(`nothing runs past the list's edge at ${width}px`, async ({ page }) => {
    await mockContainers(page)
    await page.setViewportSize({ width, height })
    await page.goto("/docker/containers")
    await expect(page.locator("[data-workspace-item]")).toHaveCount(ALL.length)
    await risen(page)

    const overflow = await page.evaluate(() => {
      const list = document.querySelector("[data-slot=container-list]")!.getBoundingClientRect()
      const bad: string[] = []
      const unbled: string[] = []
      // The rows reach 12px past the list's column on both sides for their
      // wash and fill (the page is no plain panel, so the bleed is always
      // on); nothing in a row reaches further, and its words not at all.
      const BLEED = 12
      for (const row of document.querySelectorAll<HTMLElement>(
        "[data-slot=container-list] [data-workspace-item]",
      )) {
        const box = row.getBoundingClientRect()
        if (
          Math.abs(box.left - (list.left - BLEED)) > 0.5 ||
          Math.abs(box.right - (list.right + BLEED)) > 0.5
        ) {
          unbled.push(row.dataset.workspaceName ?? "")
        }
      }
      for (const el of document.querySelectorAll<HTMLElement>(
        "[data-slot=container-list] [data-workspace-item] *",
      )) {
        const box = el.getBoundingClientRect()
        if (box.width === 0) continue
        if (box.right > list.right + BLEED + 0.5 || box.left < list.left - BLEED - 0.5) {
          bad.push(`${el.tagName} ${el.textContent?.slice(0, 30)}`)
        }
      }
      return {
        bad: bad.slice(0, 5),
        unbled: unbled.slice(0, 5),
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }
    })
    expect(overflow.bad).toEqual([])
    expect(overflow.unbled).toEqual([])
    expect(overflow.page).toBeLessThanOrEqual(1)
  })
}

for (const [width, height] of [
  [1280, 900],
  [1920, 1080],
  [390, 844],
]) {
  test(`every row is one height at ${width}px, a digest-only container's too`, async ({ page }) => {
    await mockContainers(page)
    await page.setViewportSize({ width, height })
    await page.goto("/docker/containers")
    const all = page.locator("[data-slot=container-list] [data-workspace-item]")
    await expect(all).toHaveCount(ALL.length)
    await risen(page)

    // Started by hand, of no project, its image only a digest: its second
    // line says the image's short id rather than nothing.
    const edge = page.locator('[data-workspace-name="edge-proxy"]')
    await expect(edge.getByText(EDGE_IMAGE, { exact: true })).toBeVisible()
    await expect(edge).not.toContainText("sha256")

    const heights = await all.evaluateAll((rows) =>
      rows.map(
        (r) => `${r.getAttribute("data-workspace-name")} ${r.getBoundingClientRect().height}`,
      ),
    )
    const sizes = new Set(heights.map((h) => h.split(" ")[1]))
    expect(sizes.size, heights.join("\n")).toBe(1)
  })
}

test("a reader who cannot act on containers is offered nothing to choose", async ({ page }) => {
  await mockContainers(page)
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read"],
        user: {
          id: 2,
          username: "reader",
          role: "readonly",
          totpEnabled: true,
          disabled: false,
          mustChangePassword: false,
          lastLoginAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        },
      },
    }),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")
  await expect(rows(page)).toHaveCount(ALL.length)
  await expect(page.getByRole("checkbox")).toHaveCount(0)
  await expect(row(page, "shop-web").getByRole("button", { name: "Stop" })).toHaveCount(0)
})

// A Docker daemon that hangs blocks the listing behind the feed: the socket
// stays open and sends nothing. As on the overview, three of the feed's own
// beats of silence is a feed that stopped.
test("a feed that goes silent on an open socket stops the dots and says not updating", async ({
  page,
}) => {
  await mockContainers(page)
  let beats = 0
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    // Four beats two seconds apart, as a healthy feed sends; then nothing,
    // and the socket left open.
    const send = () => {
      ws.send(JSON.stringify({ type: "containers", data: ALL, ts: 0 }))
      ws.send(JSON.stringify({ type: "stats", data: dockerStats(), ts: 0 }))
      beats += 1
    }
    send()
    const timer = setInterval(() => {
      if (beats >= 4) return clearInterval(timer)
      send()
    }, 2_000)
    ws.onClose(() => clearInterval(timer))
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")

  const toolbar = page.locator("[data-slot=list-toolbar]")
  await expect(toolbar.getByText("Live", { exact: true })).toBeVisible()
  await expect(row(page, "shop-web").locator(".animate-breathe")).toHaveCount(1)
  await expect(toolbar.getByText("Not updating", { exact: true })).toBeVisible({ timeout: 30_000 })
  expect(beats, "the feed beat four times before it went quiet").toBe(4)
  await expect(rows(page).locator(".animate-breathe")).toHaveCount(0)
  // The list stands as the feed last sent it.
  await expect(rows(page)).toHaveCount(ALL.length)
})

// A restart of the dashboard empties the event log; Docker's own flag on the
// listing still says the kernel killed it, where the log has lost the exit.
test("a container the kernel killed for memory says so from the listing when the log has lost it", async ({
  page,
}) => {
  await mockContainers(page)
  const eaten = {
    ...ALL.find((c) => c.name === "portainer")!,
    id: "ea7e".padEnd(64, "0"),
    name: "eater",
    names: ["eater"],
    state: "exited",
    status: "Exited (137) 3 minutes ago",
    oomKilled: true,
  }
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "containers", data: [...ALL, eaten], ts: 0 }))
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")
  await expect(row(page, "eater")).toContainText("Out of memory")
  // A 137 alone is docker stop's: the worker the fixture stopped reads Stopped.
  await expect(row(page, "shop-worker")).toContainText("Stopped")
})

// On a phone the image gives way to the owner, and its room is the owner's:
// held to its share of the line, a name that would have fitted was cut.
test("on a phone a container's owner takes the line the image leaves it", async ({ page }) => {
  await mockContainers(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker/containers")
  for (const [name, words] of [
    ["monitoring-uptime-kuma", "monitoring/uptime-kuma"],
    ["just-dashboard-backend-1", "Just Dashboard/backend"],
  ]) {
    const owner = page.locator(`[data-workspace-name="${name}"]`).getByText(words, { exact: true })
    await expect(owner).toBeVisible()
    expect(await owner.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  }
  // A deployment's release, or its service, still follows its project's name.
  await expect(
    page.locator('[data-workspace-name="jd-e110-r7"]').getByText("release 7", { exact: true }),
  ).toBeInViewport()
})

async function holdContainers(page: Page, width: number, height: number) {
  await mockContainers(page)
  await page.setViewportSize({ width, height })
  let listing!: () => void
  const held = new Promise<void>((resolve) => (listing = resolve))
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, async (ws) => {
    await held
    ws.send(JSON.stringify({ type: "containers", data: ALL, ts: 0 }))
    ws.send(JSON.stringify({ type: "stats", data: dockerStats(), ts: 0 }))
  })
  await page.goto("/docker/containers")
  const ghosts = page.locator("[data-slot=container-ghosts] > *")
  await expect(ghosts.first()).toBeVisible()
  await risen(page)
  return { listing, ghosts }
}

// The first row alone landed where its ghost stood: each ghost was a pixel
// short of a row, and four below xl, so the rows under it moved down.
for (const width of [1440, 820, 390]) {
  test(`every ghost is a row's height at ${width}px`, async ({ page }) => {
    const { listing, ghosts } = await holdContainers(page, width, 900)
    const boxes = (all: Element[]) =>
      all.map((el) => {
        const { top, height } = el.getBoundingClientRect()
        const { gridTemplateColumns, columnGap, paddingInline } = getComputedStyle(el)
        return { top, height, gridTemplateColumns, columnGap, paddingInline }
      })
    const before = await ghosts.evaluateAll(boxes)
    expect(before.length).toBeGreaterThan(4)
    listing()
    await expect(ghosts).toHaveCount(0)
    await risen(page)
    const after = await page
      .locator("[data-slot=container-list] [data-workspace-item]")
      .evaluateAll(boxes)
    expect(after.slice(0, before.length)).toEqual(before)
  })
}

test("a shared status wins over the last chip and clears without losing other parameters", async ({
  page,
}) => {
  await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers?status=stopped")
  await expect(row(page, "mailhog")).toBeVisible()
  await expect(row(page, "shop-web")).toHaveCount(0)
  await page.goto("/docker/containers?status=running&from=overview")
  await expect(row(page, "shop-web")).toBeVisible()
  await expect(row(page, "mailhog")).toHaveCount(0)
  await expect(row(page, "monitoring-uptime-kuma")).toHaveCount(0)
  await page.reload()
  await expect(
    page.getByRole("group", { name: "Filters" }).getByRole("button", { name: /^Running/ }),
  ).toHaveAttribute("aria-pressed", "true")
  await page.getByRole("button", { name: "Clear every filter" }).click()
  await expect(page).toHaveURL(/\/docker\/containers\?from=overview$/)
  await expect(rows(page)).toHaveCount(ALL.length)
  await page.reload()
  await expect(rows(page)).toHaveCount(ALL.length)
})

test("the project view returns after rotation without reviving a desktop selection", async ({
  page,
}) => {
  await mockContainers(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")
  const grouped = page.getByRole("radio", { name: "By project" })
  await grouped.click()
  const check = row(page, "shop-web").getByRole("checkbox")
  await check.check()
  await expect(bar(page)).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(grouped).toBeHidden()
  await expect(page.locator('li[data-workspace-name="shop-web"]')).toBeVisible()
  await expect(bar(page)).toBeHidden()
  await page.setViewportSize({ width: 844, height: 390 })
  await expect(grouped).toBeChecked()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByRole("rowgroup", { name: "shop", exact: true })).toBeVisible()
  await expect(check).not.toBeChecked()
  await expect(bar(page)).toBeHidden()
})

test("a first CPU sample explains the missing reading to the keyboard and retains a measured zero", async ({
  page,
}) => {
  await mockContainers(page)
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "containers", data: ALL }))
    ws.send(
      JSON.stringify({
        type: "stats",
        data: dockerStats().map((stat) => ({ ...stat, cpuReady: false, memUsage: 0 })),
      }),
    )
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers")
  const item = row(page, "shop-web")
  const waiting = item.getByRole("button", { name: "Waiting for a second reading" })
  await waiting.focus()
  await expect(page.locator("[data-slot=explain-content]")).toHaveText(
    "Waiting for a second reading",
  )
  await expect(item).toContainText("0 B")
  await expect(item).not.toContainText("idle")
  await page.keyboard.press("Escape")
  await expect(waiting).toBeFocused()
})
