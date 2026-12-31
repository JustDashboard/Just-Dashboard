import { expect, test, type Locator } from "@playwright/test"
import { NETS, NETWORKS, mockNetworks, user } from "./docker-networks-fixture"
import { risen } from "./risen"
import { expectPressBox, expectPressBoxes } from "./press-box"

/**
 * The Networks page against a host with eleven networks: Docker's own three,
 * two compose projects' networks, a shared `proxy`, a deployment's database
 * network, a macvlan on the LAN and two networks nothing is attached to.
 */

const id = (name: string) => NETS.find((n) => n.name === name)!.id

test("opens on the engine, with the unused networks as its verdict", async ({ page }) => {
  await mockNetworks(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks")

  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByText("Docker 29.8.0")).toBeVisible()
  await expect(identity.getByText("11 networks, 8 made here")).toBeVisible()
  await expect(identity.getByText("16 containers on them")).toBeVisible()

  // The verdict narrows the table to what it counts, and lets go when pressed again.
  const verdict = identity.getByRole("button", { name: "2 networks unused" })
  await verdict.click()
  await expect(verdict).toHaveAttribute("aria-pressed", "true")
  const table = page.getByRole("table").first()
  await expect(table.getByRole("link", { name: "old-staging", exact: true })).toBeVisible()
  await expect(table.getByRole("link", { name: "wiki_default", exact: true })).toBeVisible()
  await expect(table.getByRole("link", { name: "proxy", exact: true })).toHaveCount(0)
  await verdict.click()
  await expect(table.getByRole("link", { name: "proxy", exact: true })).toBeVisible()

  // The line is a project's: the verdict beside the name, Create network its one command.
  await expect(identity).toHaveAttribute("data-layout", "project")
  await expect(identity.getByRole("button", { name: "Create network", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Create network", exact: true })).toHaveCount(1)
  await expect(page.locator('[data-slot="stat-grid"]')).toHaveCount(0)
})

test("no band: the pool is a fact on the line, and each network's traffic its row's", async ({
  page,
}) => {
  await mockNetworks(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks")

  // Docker's built-in pools hold thirty-one networks; nine blocks are taken
  // (the macvlan's LAN subnet holds a 192.168 block of its own). The fact's
  // title names the pools and the block the next network would get.
  const identity = page.locator("[data-slot=host-identity]")
  const pool = identity.getByText("9 of 31 address blocks taken")
  await expect(pool).toBeVisible()
  await expect(pool).toHaveAttribute(
    "title",
    /built-in pools.*The next network gets 172\.25\.0\.0\/16/,
  )

  await expect(page.locator("[data-slot=bar-reading]")).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Traffic by network" })).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Recent network changes" })).toHaveCount(0)

  // What a bridge carries is its row's, beside its subnet.
  const table = page.getByRole("table").first()
  const proxy = table
    .getByRole("row")
    .filter({ has: page.getByRole("link", { name: "proxy", exact: true }) })
  await expect(proxy.getByText(/↓/)).toBeVisible()
})

test("the opening line is where it will be before the list lands, on a desk and a phone", async ({
  page,
}) => {
  for (const size of [
    { width: 1440, height: 900 },
    { width: 640, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.unrouteAll({ behavior: "ignoreErrors" })
    await mockNetworks(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/docker/networks/", async (route) => {
      await held
      return route.fallback()
    })
    await page.setViewportSize(size)
    await page.goto("/docker/networks")

    const identity = page.locator("[data-slot=host-identity]")
    await expect(identity).toBeVisible()
    await risen(page)
    const line = await identity.boundingBox()
    const toolbar = page.locator("[data-slot=list-toolbar]")
    const frame = page
      .locator("[data-slot=panel][data-framed]")
      .filter({ has: page.locator("[data-network-list]") })
    const waiting = page.locator("[data-network-ghosts] > *")
    await expect(waiting.first()).toBeVisible()
    const controls = (await toolbar.boundingBox())!
    expect((await toolbar.locator("input").boundingBox())!.x).toBe(line!.x)
    expect((await frame.boundingBox())!.y).toBeGreaterThan(controls.y + controls.height)
    const positions = (rows: Element[]) =>
      rows.slice(0, 3).map((row) => {
        const { top, height } = row.getBoundingClientRect()
        return [Math.round(top), Math.round(height)]
      })
    const before = await waiting.evaluateAll(positions)
    expect(before).toHaveLength(3)

    release()
    await expect(identity.getByRole("button", { name: "2 networks unused" })).toBeVisible()
    // A table from `xl`, the same rows drawn down below it.
    await expect(page.getByRole("link", { name: "proxy", exact: true }).first()).toBeVisible()
    await risen(page)
    expect(await identity.boundingBox()).toEqual(line)
    expect(await toolbar.boundingBox()).toEqual(controls)
    await expect(frame).toBeVisible()
    await expect(waiting).toHaveCount(0)
    const rows = page.locator("[data-network-list] > [data-workspace-item]")
    expect(await rows.evaluateAll(positions)).toEqual(before)
  }
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  // The line is one line, and a fact it has no room for is left off whole:
  // "11 networks, 8 made here" pushed the containers off it. On a phone each
  // count is said short, and every fact drawn is whole and on the line. The
  // verdict and the two counts fill it, so Docker's version, which is on the
  // overview, comes after them where there is room.
  test("the opening line says the networks and the containers, each whole", async ({ page }) => {
    await mockNetworks(page)
    await page.goto("/docker/networks")
    const identity = page.locator("[data-slot=host-identity]")
    await expect(identity.getByRole("button", { name: "2 networks unused" })).toBeVisible()
    await risen(page)
    const facts = await identity.locator("[data-one-line] [data-slot=fact]").evaluateAll((all) =>
      all
        .filter((el) => getComputedStyle(el).display !== "none")
        .map((el) => {
          const line = el.closest("[data-one-line]")!.getBoundingClientRect()
          const box = el.getBoundingClientRect()
          return {
            // What is drawn, less the dot before it.
            text: (el as HTMLElement).innerText.replace(/^[\s·]+/, "").trim(),
            inert: (el as HTMLElement).inert,
            on: box.top < line.bottom && box.right <= line.right + 1,
            whole: el.scrollWidth <= el.clientWidth + 1,
          }
        }),
    )
    expect(facts.filter((fact) => !fact.inert && fact.on).map((fact) => fact.text)).toEqual([
      "11 networks",
      "16 containers",
    ])
    for (const fact of facts.filter((each) => !each.inert)) {
      expect(fact.whole, `${fact.text} is whole`).toBe(true)
    }
  })
})

test("the networks table reads who made each network, its subnet and its members", async ({
  page,
}) => {
  await mockNetworks(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks")

  const table = page.getByRole("table").first()
  await expect(table.getByRole("columnheader")).toHaveText([
    "Network",
    "Subnet",
    "Containers",
    "Traffic",
    "Actions",
  ])
  const backend = table.getByRole("row").filter({ hasText: "shop_backend" })
  await expect(backend.getByText("compose · shop")).toBeVisible()
  await expect(backend.getByText("no internet")).toBeVisible()
  await expect(backend.getByText("via 172.19.0.1")).toBeVisible()
  await expect(backend.getByText("4 containers")).toBeVisible()

  // Docker refuses to remove a network with members, and Docker's own at all;
  // the button stays, disabled, with the reason as its name.
  await expect(
    backend.getByRole("button", { name: /cannot be removed while attached/ }),
  ).toBeDisabled()
  const bridge = table.getByRole("row").filter({ hasText: "the default bridge" })
  await expect(bridge.getByRole("button", { name: /Docker's own network/ })).toBeDisabled()
  // A local network takes `docker network connect` whatever its attachable
  // flag says; compose's networks included.
  await expect(
    backend.getByRole("button", { name: "Attach a container to shop_backend" }),
  ).toBeEnabled()
  const staging = table.getByRole("row").filter({ hasText: "old-staging" })
  await expect(staging.getByRole("button", { name: "Remove old-staging" })).toBeEnabled()

  // A network nothing is on, one carrying megabytes, the host network and one
  // with two subnets are the same row.
  const heights = await table
    .getByRole("row")
    .evaluateAll((rows) => rows.slice(1).map((row) => row.getBoundingClientRect().height))
  expect(heights).toHaveLength(11)
  expect(new Set(heights).size).toBe(1)

  // The owner chips count and narrow.
  const compose = page.getByRole("button", { name: /^Compose\s*4$/ })
  await compose.click()
  await expect(compose).toHaveAttribute("aria-pressed", "true")
  await expect(table.getByRole("row")).toHaveCount(5)

  // The name is the link to the network's own page, and the row is its larger target.
  await expect(table.getByRole("link", { name: "shop_backend", exact: true })).toHaveAttribute(
    "href",
    "/docker/networks/shop_backend",
  )
  await backend.getByText("via 172.19.0.1").click()
  await expect(page).toHaveURL(/\/docker\/networks\/shop_backend$/)
})

test("network member counts line up before the product marks and traffic", async ({ page }) => {
  await mockNetworks(page, {
    networks: NETWORKS.map((n) => (n.name === "wiki_default" ? { ...n, membersKnown: false } : n)),
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker/networks")
  const table = page.getByRole("table").first()
  const header = table.getByRole("columnheader", { name: "Containers", exact: true })
  await expect(table.locator("[data-slot=network-products]").first()).toBeVisible()
  await risen(page)
  const start = await header.evaluate(
    (el) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft),
  )
  const marks: number[] = []
  for (const [name, label] of [
    ["lan", "1 container"],
    ["shop_backend", "4 containers"],
    ["old-staging", "nothing attached"],
    ["wiki_default", "members unread"],
  ]) {
    const row = table.locator(`[data-workspace-name="${name}"]`)
    const text = (await row.getByText(label, { exact: true }).boundingBox())!
    expect(text.x, name).toBeCloseTo(start, 0)
    const products = row.locator("[data-slot=network-products]")
    if (name === "lan" || name === "shop_backend") {
      const icons = (await products.boundingBox())!
      const traffic = (await row.getByRole("cell").nth(3).boundingBox())!
      expect(icons.x).toBeGreaterThan(text.x + text.width)
      expect(icons.x + icons.width).toBeLessThan(traffic.x)
      marks.push(icons.x)
    } else {
      await expect(products).toHaveCount(0)
    }
  }
  expect(marks[1]).toBe(marks[0])
})

test("the containers table answers which network each container is on, at what address and by what name", async ({
  page,
}) => {
  await mockNetworks(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks")

  const table = page.getByRole("table").nth(1)
  const api = table.getByRole("row").filter({ hasText: "shop-api-1" })
  await expect(api.getByText("172.19.0.3")).toBeVisible()
  await expect(api.getByText("172.18.0.3")).toBeVisible()
  await expect(api.getByText("api", { exact: true })).toBeVisible()

  // On the default bridge nothing answers to a name, and the cell says so.
  const portainer = table.getByRole("row").filter({ hasText: "portainer" })
  await expect(portainer.getByText("no names on the default bridge")).toBeVisible()

  // A network's chip narrows the table to the containers on it.
  const footer = page
    .getByRole("region", { name: "Containers", exact: true })
    .locator("[data-slot=panel-footer]")
  await expect(footer).not.toContainText("16 containers")
  await api.getByRole("button", { name: "Show the containers on shop_default" }).click()
  await expect(table.getByRole("row")).toHaveCount(4)
  await expect(footer).toContainText("3 of 16 shown")
  await expect(page.getByRole("button", { name: /only shop_default/ })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(table.getByRole("row")).toHaveCount(17)
  await expect(footer).not.toContainText("shown")

  // Rates arrive with the socket's second frame.
  await expect(api.getByText(/↓ .*\/s/)).toBeVisible({ timeout: 10_000 })

  // One network or two, names or none, stopped or carrying: one height, and
  // the row under a container on two networks is where the row under one is.
  const rows = table.getByRole("row")
  const boxes = await rows.evaluateAll((all) =>
    all.slice(1).map((row) => {
      const box = row.getBoundingClientRect()
      return { y: box.y, height: box.height }
    }),
  )
  expect(boxes).toHaveLength(16)
  expect(new Set(boxes.map((box) => box.height)).size).toBe(1)
  for (let i = 1; i < boxes.length; i++) {
    expect(boxes[i].y - boxes[i - 1].y).toBe(boxes[0].height)
  }
  // Two long names stay on the row's one line.
  const alertmanager = table.getByRole("row").filter({ hasText: "monitoring-alertmanager-1" })
  await expect(alertmanager.getByText("alertmanager", { exact: true })).toBeVisible()
})

test("Remove unused prunes the networks nothing is attached to, after reading the prune", async ({
  page,
}) => {
  const mocks = await mockNetworks(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks")

  await page.getByRole("button", { name: "More actions for networks" }).click()
  await page.getByRole("menuitem", { name: "Remove unused" }).click()
  const dialog = page.getByRole("dialog", { name: "Remove unused networks" })
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused()
  const removed = dialog.getByRole("list", { name: "Networks removed" })
  await expect(removed.getByText("old-staging", { exact: true })).toBeVisible()
  await expect(removed.getByText("wiki_default", { exact: true })).toBeVisible()
  expect(mocks.writes.some((write) => write.path === "/docker/networks/prune")).toBe(false)
  await dialog.getByRole("button", { name: "Remove 2", exact: true }).click()
  await expect
    .poll(() => mocks.writes.map((w) => `${w.method} ${w.path}`))
    .toContain("POST /docker/networks/prune")
  expect(mocks.writes.find((w) => w.path === "/docker/networks/prune")?.body).toEqual({
    ids: [id("old-staging"), id("wiki_default")],
  })
})

test.describe("touch network filters", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 800 } })
  test("the second address opens without filtering or leaving the list", async ({ page }) => {
    await mockNetworks(page)
    await page.goto("/docker/networks")
    const address = page.getByRole("button", { name: "172.21.0.2", exact: true })
    await address.scrollIntoViewIfNeeded()
    await expectPressBox(address)
    await address.tap({ position: { x: 4, y: 40 } })
    const dialog = page.getByRole("dialog", { name: "Addresses for proxy" })
    await expect(dialog).toContainText("fd00:dead:beef::2")
    await dialog.getByText("fd00:dead:beef::2").tap()
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    await expect(page).toHaveURL(/\/docker\/networks$/)
  })

  test("two networks in one row have separate press areas", async ({ page }) => {
    await mockNetworks(page)
    await page.goto("/docker/networks")
    const api = page
      .getByRole("list", { name: "Containers", exact: true })
      .locator(":scope > li")
      .filter({ hasText: "shop-api-1" })
    const choices = api.getByRole("button", { name: /Show the containers on / })
    await expect(choices).toHaveCount(2)
    await api.scrollIntoViewIfNeeded()
    await expectPressBoxes(choices)
    await api
      .getByRole("button", { name: "Show the containers on shop_default" })
      .tap({ position: { x: 12, y: 2 } })
    await expect(page.getByRole("button", { name: /only shop_default/ })).toBeVisible()
  })
})

test("on a phone both lists read down the row and nothing scrolls sideways", async ({ page }) => {
  await mockNetworks(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker/networks")

  await expect(page.getByRole("columnheader")).toHaveCount(0)
  const networks = page.getByRole("list", { name: "Networks", exact: true })
  await expect(networks.getByRole("link", { name: "shop_backend", exact: true })).toBeVisible()
  await expect(page.getByLabel("Find networks and containers")).toBeInViewport()
  await expect(networks.locator(":scope > li").nth(2)).toBeInViewport({ ratio: 1 })
  await expect(
    page.locator("[data-slot=panel-header]").getByText("Networks", { exact: true }),
  ).toHaveCount(0)
  await expect(page.getByRole("button", { name: "More actions for networks" })).toBeInViewport()
  const containers = page.getByRole("list", { name: "Containers", exact: true })
  await expect(containers.getByRole("button", { name: "shop-db-1" })).toBeVisible()

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)

  // A single control opens every network filter without displacing the first rows.
  const filters = page.getByLabel("Made by", { exact: true }).getByRole("button")
  await expect(filters).toHaveCount(1)
  const toolbar = page.locator("[data-slot=list-toolbar]")
  const height = (await toolbar.boundingBox())!.height
  await filters.click()
  const categories = page.getByRole("menuitemradio")
  await expect(categories).toHaveCount(6)
  await page.getByRole("menuitemradio", { name: /^Compose\s*4$/ }).click()
  await expect(networks.locator(":scope > li")).toHaveCount(4)
  await expect(filters).toContainText("Compose")
  expect((await toolbar.boundingBox())!.height).toBe(height)
  await filters.click()
  await page.getByRole("menuitemradio", { name: /^All networks/ }).click()
  await expect(filters).toHaveText("Filters")
  await expect(networks.locator(":scope > li").nth(4)).toBeVisible()

  // Every container filter is still in reach without a sideways scroll.
  for (const strip of ["Which containers"]) {
    const chips = page.getByLabel(strip, { exact: true }).getByRole("button")
    const edges = await chips.evaluateAll((all) =>
      all.map((chip) => {
        const box = chip.getBoundingClientRect()
        return { left: box.left, right: box.right }
      }),
    )
    expect(edges.length).toBeGreaterThan(2)
    for (const edge of edges) {
      expect(edge.left).toBeGreaterThanOrEqual(0)
      expect(edge.right).toBeLessThanOrEqual(390)
    }
  }

  // A network with traffic, one with none and one with nothing on it are one
  // height. A container is as tall as the networks it is on, so its state and
  // its rates move nothing: running or stopped, one height for one network and
  // one for two, and no room held in the first for the second.
  await expect(networks.getByText(/↓ .*\/s/).first()).toBeVisible({ timeout: 10_000 })
  const heights = (list: Locator) =>
    list.locator(":scope > li").evaluateAll((all) =>
      all.map((item) => ({
        lines: item.querySelectorAll("li").length,
        height: Math.round(item.getBoundingClientRect().height),
      })),
    )
  const networkRows = await heights(networks)
  expect(networkRows.length).toBeGreaterThan(10)
  expect(new Set(networkRows.map((row) => row.height)).size).toBe(1)
  const containerRows = await heights(containers)
  expect(containerRows.length).toBeGreaterThan(10)
  const of = (lines: number) => [
    ...new Set(containerRows.filter((row) => row.lines === lines).map((row) => row.height)),
  ]
  expect(of(1)).toHaveLength(1)
  expect(of(2)).toHaveLength(1)
  expect(of(2)[0] - of(1)[0]).toBeLessThanOrEqual(24)

  // A row opens the network's page.
  await networks.getByRole("link", { name: "shop_backend", exact: true }).click()
  await expect(page).toHaveURL(/\/docker\/networks\/shop_backend$/)
})

test.describe("network row touch targets", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 700 } })

  test("the name, subnet, members and both traffic rates fit the same row", async ({ page }) => {
    await mockNetworks(page)
    await page.goto("/docker/networks")
    const networks = page.getByRole("list", { name: "Networks", exact: true })
    const first = networks.locator(":scope > li").first()
    const name = "jd-e6-db-gqfymsmso5i7"
    const link = first.getByRole("link", { name, exact: true })
    const menu = first.getByRole("button", { name: `More actions for ${name}` })
    await expect(first.getByText("a deployment's database network")).toBeVisible()
    await expect(first.getByText("172.22.0.0/16", { exact: true })).toBeVisible()
    await expect(first.getByText("2 containers", { exact: true })).toBeVisible()
    await expect(first.getByText(/↓ .*\/s/)).toBeVisible({ timeout: 10_000 })
    await expect(first.getByText(/↑ .*\/s/)).toBeVisible()
    await expect(first.getByRole("button")).toHaveCount(1)
    await expectPressBox(page.getByLabel("Made by", { exact: true }).getByRole("button"))
    await expect(first).not.toHaveAttribute("tabindex", "0")
    await expect(networks.locator('[data-workspace-name="proxy"]').getByText("+1")).toBeVisible()
    for (const width of [320, 360, 390, 820, 1024]) {
      await page.setViewportSize({ width, height: 700 })
      await first.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
      await expectPressBox(link)
      await expectPressBox(menu)
      // A page that fits can still hide half a CIDR or wrap a live rate.
      const cut = await networks
        .locator("[data-slot=network-facts]")
        .evaluateAll((all) =>
          all.flatMap((facts) =>
            [facts, ...facts.querySelectorAll("div, span, p")]
              .filter(
                (el) =>
                  el.clientWidth > 0 &&
                  (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1),
              )
              .map((el) => el.textContent),
          ),
        )
      expect(cut, `readings at ${width}px`).toEqual([])
      const facts = await first.locator("[data-slot=network-facts]").boundingBox()
      const title = await link.boundingBox()
      if (width < 640) {
        expect(facts!.x).toBe(title!.x)
        expect(facts!.y).toBeGreaterThanOrEqual(title!.y + title!.height)
      } else {
        expect(facts!.x).toBeGreaterThanOrEqual(title!.x + title!.width)
        expect(facts!.y).toBeLessThan(title!.y + title!.height)
      }
      const heights = await networks
        .locator(":scope > li")
        .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height))
      expect(new Set(heights).size).toBe(1)
    }
  })

  test("the running count needs a live state for every network member", async ({ page }) => {
    const monitoring = NETWORKS.find((n) => n.name === "monitoring_default")!
    const shop = NETWORKS.find((n) => n.name === "shop_backend")!
    const [old, ...rest] = shop.endpoints
    await mockNetworks(page, {
      networks: [monitoring, { ...shop, endpoints: [{ ...old, container: "replaced" }, ...rest] }],
    })
    await page.goto("/docker/networks")
    const partial = page.locator('[data-workspace-name="monitoring_default"]')
    const stale = page.locator('[data-workspace-name="shop_backend"]')
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      // Seeing the warning first proves the container stream has answered.
      const label = width === 1440 ? "3 running" : "3 of 4 running"
      const warning = partial.getByText(label, { exact: true })
      await expect(warning).toBeVisible()
      await expect(warning).toHaveClass(/text-warning/)
      await expect(stale.getByText("4 containers", { exact: true })).toBeVisible()
      await expect(stale).not.toContainText("running")
    }
  })

  test("enlarged text gives long network names, subnets and live rates room", async ({ page }) => {
    const network = NETWORKS.find((n) => n.name === "shop_backend")!
    const name = "production_private_database_network_386"
    const cidr = "fd00:abcd:0123:aaaa:bbbb:cccc:dddd:ee00/120"
    await mockNetworks(page, {
      networks: [{ ...network, name, ipv6: true, subnets: [cidr, ...network.subnets] }],
    })
    await page.goto("/docker/networks")
    const row = page.locator(`[data-workspace-name="${name}"]`)
    const title = row.getByRole("link", { name, exact: true })
    const menu = row.getByRole("button", { name: `More actions for ${name}` })
    const subnet = row.getByText(cidr, { exact: true })
    const members = row.getByText("4 containers", { exact: true })
    const down = row.getByText(/↓ .*\/s/)
    const up = row.getByText(/↑ .*\/s/)
    await expect(down).toBeVisible({ timeout: 10_000 })
    await expect(row.getByText("no internet")).toBeVisible()
    await expect(row.getByText("IPv6")).toBeVisible()
    await expect(row.getByText("+1")).toBeVisible()
    await page.evaluate(() => document.fonts.ready)

    for (const scale of [150, 200]) {
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}%`
      }, scale)
      // A name is body text: 15px on a phone.
      await expect(title).toHaveCSS("font-size", `${(15 * scale) / 100}px`)
      // The row is taller than the screen at 200%: its name is what is pressed.
      await title.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
      await expectPressBoxes(title.or(menu))
      const cut = await row.evaluate((el) =>
        [el, ...el.querySelectorAll("a, div, span, p")]
          .filter(
            (part) =>
              part.clientWidth > 0 &&
              (part.scrollWidth > part.clientWidth + 1 ||
                part.scrollHeight > part.clientHeight + 1),
          )
          .map((part) => part.textContent),
      )
      expect(cut, `network row at ${scale}%`).toEqual([])
      const link = (await title.boundingBox())!
      expect(link.x + link.width).toBeLessThanOrEqual((await menu.boundingBox())!.x)
      let bottom = link.y + link.height
      for (const item of [subnet, members, down, up]) {
        const box = (await item.boundingBox())!
        expect(box.y).toBeGreaterThanOrEqual(bottom - 1)
        bottom = box.y + box.height
      }
    }
  })

  test("the menu explains a refusal and opens only the requested dialog", async ({ page }) => {
    const mocks = await mockNetworks(page)
    await page.goto("/docker/networks")
    const actions = page.getByRole("button", { name: "More actions for shop_backend" })
    await actions.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
    await expectPressBox(actions)
    await actions.tap({ position: { x: 12, y: 2 } })
    const menu = page.getByRole("menu")
    const remove = menu.getByRole("menuitem", { name: /^Remove/ })
    await expect(remove).toBeDisabled()
    const why = remove.getByText("In use by 4 containers — cannot be removed while attached")
    await expect(why).toBeInViewport({ ratio: 1 })
    expect(await why.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await menu.getByRole("menuitem", { name: "Attach a container", exact: true }).tap()
    const attach = page.getByRole("dialog", { name: "Attach a container" })
    await expect(attach).toBeVisible()
    await expect(attach.locator("[data-slot=dialog-subject]")).toHaveText("shop_backend")
    await expect(attach.getByRole("combobox")).toBeEnabled()
    await expect(attach.getByRole("button", { name: "Attach", exact: true })).toBeDisabled()
    await page.keyboard.press("Escape")
    await expect(attach).toBeHidden()
    await page.getByRole("button", { name: "More actions for old-staging" }).tap()
    await menu.getByRole("menuitem", { name: "Remove", exact: true }).tap()
    const review = page.getByRole("dialog", { name: "Remove old-staging" })
    await expect(review).toBeVisible()
    await expect(review.getByRole("button", { name: "Cancel", exact: true })).toBeFocused()
    await expect(page).toHaveURL(/\/docker\/networks$/)
    expect(mocks.writes.filter((write) => write.path.startsWith("/docker/networks"))).toEqual([])
  })

  test("both refusals stay readable when membership is unknown", async ({ page }) => {
    const network = NETWORKS.find((n) => n.name === "shop_backend")!
    await mockNetworks(page, {
      networks: [{ ...network, scope: "swarm", membersKnown: false, usedBy: [] }],
    })
    await page.goto("/docker/networks")
    const row = page.locator('[data-workspace-name="shop_backend"]')
    await expect(row.getByText("members unread")).toBeVisible()
    await expect(row).not.toContainText("nothing attached")
    await row.getByRole("button", { name: "More actions for shop_backend" }).tap()
    const menu = page.getByRole("menu")
    for (const reason of [/made without --attachable/, /cannot judge a removal/]) {
      await expect(menu.getByRole("menuitem", { name: reason })).toBeDisabled()
      await expect(menu.getByText(reason)).toBeInViewport({ ratio: 1 })
      await page.keyboard.press("ArrowDown")
      await expect(menu.getByRole("menuitem", { name: reason })).toBeFocused()
      await page.keyboard.press("Enter")
      await expect(menu).toBeVisible()
      await expect(page.getByRole("dialog")).toHaveCount(0)
    }
    await page.keyboard.press("Escape")
    await expect(menu).toBeHidden()
    await expect(page).toHaveURL(/\/docker\/networks$/)
  })
})

test("traffic, containers and controls stay inside their desktop columns", async ({ page }) => {
  await mockNetworks(page)
  await page.goto("/docker/networks")
  for (const width of [1280, 1366, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    const table = page.getByRole("table").first()
    await expect(table.getByText(/↓ .*\/s/).first()).toBeVisible()
    await risen(page)
    const cut = await table
      .getByRole("cell")
      .evaluateAll((cells) =>
        cells
          .filter((cell) => cell.scrollWidth > cell.clientWidth + 1)
          .map((cell) => cell.textContent),
      )
    expect(cut, `network columns at ${width}px`).toEqual([])
    const counts = table.getByText(/^\d+ containers?$/)
    const starts = await counts.evaluateAll((all) =>
      all.map((item) => Math.round(item.getBoundingClientRect().left)),
    )
    expect(starts.length).toBeGreaterThan(3)
    expect(new Set(starts).size).toBe(1)
  }
})

test("a phone network row leaves selected text alone and honours a modified press", async ({
  page,
}) => {
  await mockNetworks(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker/networks")

  const row = page
    .getByRole("list", { name: "Networks", exact: true })
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: "shop_backend", exact: true }) })
  const owner = row.getByText("compose · shop", { exact: true })
  await owner.selectText()
  await owner.dispatchEvent("click")
  expect(await page.evaluate(() => window.getSelection()?.toString())).toContain("compose · shop")
  await page.evaluate(() => window.getSelection()?.removeAllRanges())

  // A popup has no access to this page's mocked session.
  const destination = /\/docker\/networks\/shop_backend$/
  await page
    .context()
    .route(
      destination,
      (route) => route.fulfill({ contentType: "text/html", body: "shop_backend" }),
      { times: 1 },
    )
  const [tab] = await Promise.all([
    page.waitForEvent("popup"),
    owner.click({ modifiers: ["ControlOrMeta"] }),
  ])
  await expect(tab).toHaveURL(destination)
  await tab.close()
  await expect(page).toHaveURL(/\/docker\/networks$/)

  await owner.click()
  await expect(page).toHaveURL(destination)
})

test("a reader sees every network and is offered no change", async ({ page }) => {
  await mockNetworks(page)
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...user,
        capabilities: ["read"],
        user: { ...user.user, role: "readonly" },
      }),
    }),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks")

  const table = page.getByRole("table").first()
  await expect(table.getByRole("link", { name: "shop_backend", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Create network" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "More actions for networks" })).toHaveCount(0)
  await expect(table.getByRole("button")).toHaveCount(0)

  await page.setViewportSize({ width: 320, height: 700 })
  const networks = page.getByRole("list", { name: "Networks", exact: true })
  await expect(networks.getByRole("link", { name: "shop_backend", exact: true })).toBeVisible()
  await expect(networks.getByRole("button")).toHaveCount(0)
})

test("a host that lists no networks says so, and gives no verdict on none", async ({ page }) => {
  await mockNetworks(page, { networks: [], events: [] })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks")

  await expect(page.getByText("No networks", { exact: true })).toBeVisible()
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByText("0 networks, 0 made here")).toBeVisible()
  await expect(identity.getByText(/Every network in use|unused/)).toHaveCount(0)
  await expect(identity.getByRole("button", { name: "Create network", exact: true })).toBeVisible()
})
