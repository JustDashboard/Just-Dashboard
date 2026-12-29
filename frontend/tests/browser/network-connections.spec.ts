import { doubleNetworkText, expectNetworkSubjects } from "./network-reflow"
import { choosePageView, openPageViews } from "./page-views"
import { expectNetworkDetail } from "./network-detail"
import { expect as baseExpect, test, type Page } from "@playwright/test"
import { admin, json, loaded, type Mutation } from "./network-fixture"
import {
  blocks as blocksFixture,
  connectionsWithQuality,
  openMaturity,
  pastHourFlows,
  peerDetail,
} from "./network-traffic-maturity-fixture"
import { expectPhoneScreen } from "./phone-screen"
import { expectPressBox } from "./press-box"
import { risen } from "./risen"

// The Connections list and a remote address's own page, against the Network
// mocks: what the list opens on, that its cards hold one height, that the old
// sheet's place is a page with an address, and that every verb the page had
// still works and a read-only account is offered none it cannot use.

const expect = baseExpect.configure({ timeout: 15_000 })
test.describe.configure({ timeout: 120_000 })

const readOnly = { ...admin, capabilities: ["read"], user: { ...admin.user, role: "readonly" } }

/** Cards with and without the optional parts: a second program, a service, a block. */
const mixed = {
  ...connectionsWithQuality,
  peers: [
    { ...connectionsWithQuality.peers[0], processes: ["caddy", "dockerd"] },
    { ...connectionsWithQuality.peers[1] },
    { ...connectionsWithQuality.peers[3], service: undefined },
    ...connectionsWithQuality.peers.slice(4),
  ],
}

const card = (page: Page, address: string) =>
  page.locator("[data-slot=choice-row]").filter({ hasText: address })

async function visit(page: Page, path: string) {
  await page.goto(path)
  await loaded(page)
}

async function cardHeights(page: Page) {
  await risen(page)
  return page
    .locator("[data-slot=choice-list][aria-label='Live addresses'] > [data-slot=choice-row]")
    .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)))
}

for (const width of [1280, 390]) {
  test.describe(`${width} wide`, () => {
    test.use({ viewport: { width, height: 900 } })

    test(`the list opens on its line and its readings, every card one height, at ${width}`, async ({
      page,
    }) => {
      await openMaturity(page, [], { "/connections": mixed })
      await visit(page, "/network/connections")

      await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
      await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
      const identity = page.locator("[data-slot=host-identity]").first()
      await expect(identity).toContainText("214 sockets")
      await expect(identity).toContainText("7 remote addresses, 3 from the internet")
      // The callers were a wiring picture until 0.9.22 (#721); they are reading lines now.
      await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
      await expect(page.locator("[data-slot=connections-readings]")).toBeVisible()
      // The figures the tiles carried are said once: what listens is in the callers' head.
      await expect(identity).not.toContainText("listening")
      await expect(page.getByRole("link", { name: "Listening ports" })).toHaveCount(1)

      const heights = await cardHeights(page)
      expect(heights.length).toBe(7)
      expect(new Set(heights).size, `card heights ${heights.join(", ")}`).toBe(1)
      const addresses = page.getByRole("list", { name: "Live addresses" })
      const callers = page.getByRole("region", { name: "Where the callers are" })
      if (width === 390) {
        await expect(page.getByRole("textbox", { name: "Filter connections" })).toBeInViewport()
        await expect(page.getByRole("button", { name: /^From the internet/ })).toBeInViewport()
        await expect(addresses.getByRole("listitem").nth(1)).toBeInViewport({ ratio: 1 })
        const list = (await addresses.boundingBox())!
        expect((await callers.boundingBox())!.y).toBeGreaterThan(list.y + list.height)
      } else {
        expect((await callers.boundingBox())!.y).toBeLessThan((await addresses.boundingBox())!.y)
      }
      // The card after a blocked one, with a second program and without a
      // service, sits where the same card would sit without any of them.
      await expect(card(page, "203.0.113.77")).toContainText("blocked")
      const step = await page
        .locator("[data-slot=choice-list][aria-label='Live addresses'] > [data-slot=choice-row]")
        .evaluateAll((rows) =>
          rows
            .slice(1)
            .map((row, i) =>
              Math.round(row.getBoundingClientRect().top - rows[i].getBoundingClientRect().top),
            ),
        )
      expect(new Set(step).size, `card steps ${step.join(", ")}`).toBe(1)

      // Every control on a card is drawn without a pointer to reveal it.
      const hidden = await page.evaluate(() =>
        Array.from(
          document.querySelectorAll<HTMLElement>(
            "[data-slot='choice-row'] button, [data-slot='choice-row'] a",
          ),
        )
          .filter((el) => parseFloat(getComputedStyle(el).opacity) < 0.1)
          .map((el) => el.getAttribute("aria-label") ?? el.outerHTML.slice(0, 120)),
      )
      expect(hidden).toEqual([])
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflow).toBeLessThanOrEqual(0)
    })

    test(`the line opens in the same place loading and loaded, at ${width}`, async ({ page }) => {
      await openMaturity(page, [])
      let release: () => void = () => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      await page.route("**/api/v1/connections", async (route) => {
        await held
        return json(route, connectionsWithQuality)
      })
      await page.goto("/network/connections")
      const identity = page.locator("[data-slot=host-identity]").first()
      await expect(identity).toContainText("Reading the connection table")
      const readings = page.locator("[data-slot=connections-readings]")
      await expect(readings.locator("[data-slot=skeleton]").first()).toBeVisible()
      await expect(readings).toHaveAttribute("data-loading", "true")
      await risen(page)
      const before = await identity.boundingBox()
      const waiting = await readings.boundingBox()
      release()
      await expect(identity).toContainText("214 sockets")
      await expect(readings.locator("[data-slot=skeleton]")).toHaveCount(0)
      await risen(page)
      const after = await identity.boundingBox()
      expect(after?.y).toBe(before?.y)
      // On a phone the facts wrap once they are read; wide, the line and the
      // readings under it hold their place too.
      if (width === 1280) {
        expect(after?.height).toBe(before?.height)
        expect((await readings.boundingBox())?.y).toBe(waiting?.y)
      }

      // The readings remember how many programs they said, so on the next
      // visit they wait at that height and the list under them does not move.
      let again: () => void = () => {}
      const second = new Promise<void>((resolve) => (again = resolve))
      await page.unroute("**/api/v1/connections")
      await page.route("**/api/v1/connections", async (route) => {
        await second
        return json(route, connectionsWithQuality)
      })
      await page.reload()
      const section = page.getByRole("region", { name: "Remote addresses" })
      await expect(readings.locator("[data-slot=skeleton]").first()).toBeVisible()
      await risen(page)
      const waited = await section.boundingBox()
      again()
      await expect(identity).toContainText("214 sockets")
      await expect(readings.locator("[data-slot=skeleton]")).toHaveCount(0)
      await risen(page)
      expect((await section.boundingBox())?.y).toBe(waited?.y)
    })

    test(`the internet and program readings narrow the list at ${width}`, async ({ page }) => {
      await openMaturity(page, [])
      await visit(page, "/network/connections")
      await page.getByRole("button", { name: "Show only the addresses from the internet" }).click()
      // The two chips are one named choice.
      const scope = page.getByRole("group", { name: "Which peers to show" })
      await expect(scope.getByRole("button")).toHaveText([/^Everything/, /^From the internet/])
      await expect(scope.getByRole("button", { name: /From the internet/ })).toHaveAttribute(
        "aria-pressed",
        "true",
      )
      await expect(page.locator("[data-slot=choice-list] > [data-slot=choice-row]")).toHaveCount(4)
      await page.getByRole("button", { name: "Show every address" }).click()
      await page.getByRole("button", { name: "Show the addresses connected to postgres" }).click()
      await expect(page.getByRole("textbox", { name: "Filter connections" })).toHaveValue(
        "postgres",
      )
      if (width === 390) {
        await expect(page.getByRole("region", { name: "Remote addresses" })).toBeFocused()
        await expect(page.getByRole("list", { name: "Live addresses" })).toBeInViewport({
          ratio: 1,
        })
      }
      await expect(page.locator("[data-slot=choice-list] > [data-slot=choice-row]")).toHaveCount(2)
    })

    test(`an address is a page of its own, at ${width}`, async ({ page }) => {
      await openMaturity(page, [])
      await visit(page, "/network/connections")
      await card(page, "198.51.100.23").getByRole("link", { name: "Open 198.51.100.23" }).click()
      await expect(page).toHaveURL(/\/network\/connections\/198\.51\.100\.23$/)
      const identity = page.locator("[data-slot=host-identity]").first()
      await expect(identity).toContainText("198.51.100.23")
      await expect(identity).toContainText("18 sockets, 14 active")
      await expect(identity).toContainText("connected")
      const tuples = page.getByLabel("Connections with 198.51.100.23", { exact: true })
      await expect(tuples.getByRole("listitem")).toHaveCount(18)
      await expect(tuples).toContainText("203.0.113.10:443")
      const closed = page.getByLabel("Closed connections with 198.51.100.23")
      const range = closed.getByText(/closed between .+ and .+/)
      await expect(range).toBeVisible()
      expect(await range.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
      await expect(
        page.getByText("Reads were 10.2 s apart. Short connections can be missed."),
      ).toBeVisible()
      await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflow).toBeLessThanOrEqual(0)

      // A socket with counters and one without are lines of one height, and
      // none runs past the column: a table of eight columns was cut off here.
      await risen(page)
      const lines = await tuples.locator("> li").evaluateAll((items) =>
        items.map((item) => {
          const box = item.getBoundingClientRect()
          const parent = item.parentElement!.getBoundingClientRect()
          return {
            height: Math.round(box.height),
            inside: box.right <= parent.right + 0.5 && item.scrollWidth <= item.clientWidth,
          }
        }),
      )
      expect(lines).toHaveLength(18)
      // One height but for the hairline between them.
      const tall = lines.map((line) => line.height)
      expect(Math.max(...tall) - Math.min(...tall)).toBeLessThanOrEqual(1)
      expect(lines.every((line) => line.inside)).toBe(true)
      // The command stands beside the address on its row, never over it: on
      // a phone too, where it is drawn as its icon at the row's far end.
      const name = await identity.getByText("198.51.100.23", { exact: true }).boundingBox()
      const command = await page
        .getByRole("button", { name: "Block at the firewall" })
        .boundingBox()
      expect(name!.x + name!.width).toBeLessThanOrEqual(command!.x)
      if (width === 390)
        expect(
          Math.abs(command!.y + command!.height / 2 - (name!.y + name!.height / 2)),
        ).toBeLessThanOrEqual(1)

      await page.getByRole("button", { name: "Actions for 198.51.100.23" }).click()
      const menu = page.getByRole("menu")
      const lookup = menu.getByRole("menuitem", { name: "Reverse lookup" })
      await expect(lookup).toBeVisible()
      if (width === 390) {
        await expectPhoneScreen(menu, "destinations", width, 900)
        await expectPressBox(lookup)
      } else {
        await expect(menu.getByRole("menuitem", { name: "Back" })).toHaveCount(0)
        expect((await menu.boundingBox())!.width).toBeLessThan(width)
      }
      await lookup.click()
      await expect(page).toHaveURL("/network/tools?tool=dns&target=198.51.100.23&record=PTR")
    })

    test(`an address's line opens in the same place before its reads land, at ${width}`, async ({
      page,
    }) => {
      await openMaturity(page, [])
      let release: () => void = () => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      await page.route("**/api/v1/connections", async (route) => {
        await held
        return json(route, connectionsWithQuality)
      })
      await page.route("**/api/v1/connections/*", async (route) => {
        await held
        return json(route, peerDetail())
      })
      await page.goto("/network/connections/198.51.100.23")
      const identity = page.locator("[data-slot=host-identity]").first()
      await expect(identity).toContainText("reading")
      const controls = page.locator("[data-slot=page-view-controls]")
      await expect(controls.locator("[data-slot=page-view-picker]")).toContainText("Live")
      await risen(page)
      const before = { line: await identity.boundingBox(), controls: await controls.boundingBox() }
      release()
      await expect(identity).toContainText("18 sockets, 14 active")
      await expect(identity).toContainText("seen for")
      await risen(page)
      expect((await identity.boundingBox())?.y).toBe(before.line?.y)
      // On a phone the facts wrap once they are read; wide, the views under
      // the line hold their place too.
      if (width === 1280) expect((await controls.boundingBox())?.y).toBe(before.controls?.y)
      await openPageViews(page)
      await expect(page.getByRole("tablist", { name: "Views of 198.51.100.23" })).toHaveAttribute(
        "aria-orientation",
        "vertical",
      )
    })
  })
}

test("a new address fits beside the phone picker without moving the list", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.clock.install()
  await openMaturity(page, [])
  await visit(page, "/network/connections")
  const list = page.locator("[data-slot=choice-list][aria-label='Live addresses']")
  const picker = page.locator("[data-slot=page-view-picker]")
  await expect(list).toBeVisible()
  await expect(picker).toContainText("Live")
  await risen(page)
  const top = (await list.boundingBox())!.y
  const address = "192.0.2.229"
  await page.route("**/api/v1/connections", (route) =>
    json(route, {
      ...connectionsWithQuality,
      peers: [...connectionsWithQuality.peers, { ...connectionsWithQuality.peers[0], address }],
    }),
  )
  await page.clock.fastForward(10_001)
  const pending = page.getByRole("button", { name: /Show 1 new address/ })
  await expect(pending).toBeVisible()
  await expect(card(page, address)).toHaveCount(0)
  const button = (await pending.boundingBox())!
  const control = (await picker.boundingBox())!
  expect(control.x + control.width).toBeLessThanOrEqual(button.x)
  expect(button.x + button.width).toBeLessThanOrEqual(390)
  expect((await list.boundingBox())!.y).toBe(top)
  await pending.click()
  await expect(card(page, address)).toBeVisible()
})

test("the callers' readings are as tall waiting as read", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openMaturity(page, [])
  await visit(page, "/network/connections")
  const readings = page.locator("[data-slot=connections-readings]")
  await risen(page)
  const read = await readings.boundingBox()

  // The next visit waits on the lines this one said.
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/connections", async (route) => {
    await held
    return json(route, connectionsWithQuality)
  })
  await page.reload()
  await expect(readings).toHaveAttribute("data-loading", "true")
  await risen(page)
  expect((await readings.boundingBox())?.height).toBe(read?.height)
  release()
  await expect(readings.locator("[data-slot=skeleton]")).toHaveCount(0)
  await risen(page)
  expect((await readings.boundingBox())?.height).toBe(read?.height)
})

test("the address page holds what the sheet held, and its views are in the address", async ({
  page,
}) => {
  await openMaturity(page, [])
  await page.goto("/network/connections/198.51.100.23")
  // What the list's row once carried under the address is its summary.
  const reached = page.getByLabel("Where it connects")
  await expect(reached).toContainText("TCP/UDP")
  await expect(reached).toContainText("from 51022, 51023, 51024 +15")
  await expect(reached).toContainText("14 established, 3 time-wait, 1 connected")
  const listener = reached.getByRole("link", {
    name: "What listens on port 443 on this server",
    exact: true,
  })
  await expect(listener).toHaveAttribute("href", "/proxy/ports?q=:443")
  const tuples = page.getByLabel("Connections with 198.51.100.23", { exact: true })
  await expect(tuples).toContainText("51022")
  await expect(tuples).toContainText(/≥ 1h \d+m/)
  await expect(tuples).toContainText("2.0 GB")
  await expect(tuples).toContainText("no counters")
  await expect(tuples).toContainText("round trip 32 ms")
  await expect(tuples).toContainText("established")
  // What TCP carried over every socket, on the section's line.
  await expect(page.getByLabel("Live sockets", { exact: true })).toContainText("↓ 85.8 MB ↑ 2.0 GB")
  await expect(page.getByLabel("Closed connections with 198.51.100.23")).toContainText(
    "open at least 10m",
  )
  const layers = page.getByLabel("Across the layers")
  await expect(layers).toContainText("deny in from 198.51.100.0/24 to port 22")
  await expect(layers).toContainText("Answered through ens3 via 203.0.113.1 from 203.0.113.10")
  await expect(layers).toContainText("2 socket rows in the last day")
  // Each layer opens the page that owns it; the rest of the sheet's links
  // are in the line's menu.
  await expect(layers.getByRole("link", { name: "Trace the route" })).toHaveAttribute(
    "href",
    "/network/tools?tool=traceroute&target=198.51.100.23",
  )
  await expect(layers.getByRole("link", { name: "Open the firewall" })).toHaveAttribute(
    "href",
    "/network/firewall",
  )
  await expect(layers.getByRole("link", { name: "Open socket history" })).toHaveAttribute(
    "href",
    "/network/flows",
  )
  await expect(page.getByText(/Unconnected UDP sockets have no peer/)).toHaveCount(0)
  await page.getByRole("button", { name: "About socket sampling" }).click()
  const sampling = page.getByRole("dialog", { name: "About socket sampling" })
  for (const limit of connectionsWithQuality.quality.limits)
    await expect(sampling).toContainText(limit)
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Actions for 198.51.100.23" }).click()
  for (const verb of [
    "Who owns this address",
    "Reverse lookup",
    "Trace the route to it",
    "Investigate a path",
    "Capture packets",
  ]) {
    await expect(page.getByRole("menuitem", { name: verb })).toBeVisible()
  }
  await page.getByRole("menuitem", { name: "Capture packets" }).click()
  await expect(page).toHaveURL(/\/network\/captures/)
  await page.goBack()

  await choosePageView(page, "A past hour")
  await expect(page).toHaveURL(/\?tab=past$/)
  const recorded = page.getByLabel("Recorded sockets with 198.51.100.23")
  await expect(recorded).toContainText("caddy")
  await page.getByRole("combobox", { name: "Which hour" }).click()
  await page.getByRole("option").nth(2).click()
  await expect(page).toHaveURL(/\?tab=past&hour=\d{4}-\d\d-\d\dT\d\d%3A00%3A00Z$/)
  await page.reload()
  await openPageViews(page)
  await expect(page.getByRole("tab", { name: "A past hour" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
})

test("an address keeps the whole page and returns to the narrowed list", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openMaturity(page, [])
  await visit(page, "/network/connections")
  await page.getByRole("button", { name: /From the internet/ }).click()
  await card(page, "198.51.100.23").getByRole("link", { name: "Open 198.51.100.23" }).click()
  await expect(page).toHaveURL(/\/network\/connections\/198\.51\.100\.23$/)
  await choosePageView(page, "A past hour")
  await expect(page).toHaveURL(/\/network\/connections\/198\.51\.100\.23\?tab=past/)
  const back = await expectNetworkDetail(page, "address", "Connections")
  await back.click()
  await expect(page.getByRole("button", { name: /From the internet/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
})

test("a block from a card's menu asks why and until when", async ({ page }) => {
  const mutations: Mutation[] = []
  await openMaturity(page, mutations)
  await visit(page, "/network/connections")
  // Already blocked, and on the tailnet: neither is offered a block.
  for (const address of ["203.0.113.77", "100.110.34.9"]) {
    await card(page, address)
      .getByRole("button", { name: `Actions for ${address}` })
      .click()
    await expect(page.getByRole("menuitem", { name: "Who owns this address" })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: "Block at the firewall" })).toHaveCount(0)
    await page.keyboard.press("Escape")
  }
  await card(page, "192.0.2.145").getByRole("button", { name: "Actions for 192.0.2.145" }).click()
  await page.getByRole("menuitem", { name: "Block at the firewall" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByLabel("Reason")).toHaveValue("connected to SSH on 22")
  await dialog.getByRole("button", { name: "Block 192.0.2.145" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/firewall/blocks")?.body)
    .toMatchObject({ address: "192.0.2.145", reason: "connected to SSH on 22" })

  await card(page, "198.51.100.23")
    .getByRole("button", { name: "Actions for 198.51.100.23" })
    .click()
  await page.getByRole("menuitem", { name: "Trace the route to it" }).click()
  await expect(page).toHaveURL(/\/network\/tools\?tool=traceroute&target=198\.51\.100\.23/)
})

test("the address page blocks, lifts, and never offers a private address a block", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await openMaturity(page, mutations)
  await page.goto("/network/connections/198.51.100.23")
  const block = page.getByRole("button", { name: "Block at the firewall" })
  await block.click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByLabel("Reason")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(block).toBeFocused()
  expect(mutations.some((m) => m.method !== "GET")).toBe(false)
  await block.press("Enter")
  await expect(dialog.getByLabel("Reason")).toHaveValue("connected to HTTPS on 443")
  await dialog.getByLabel("Reason").fill("scraping")
  await dialog.getByRole("button", { name: "Block 198.51.100.23" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/firewall/blocks")?.body)
    .toMatchObject({ address: "198.51.100.23", reason: "scraping" })

  await page.goto("/network/connections/203.0.113.77")
  await expect(page.locator("[data-slot=host-identity]").first()).toContainText(/blocked · ends in/)
  await expect(page.getByRole("button", { name: "Block at the firewall" })).toHaveCount(0)
  await page.getByRole("button", { name: "Lift the block" }).click()
  await page.getByRole("button", { name: "Lift", exact: true }).click()
  await expect
    .poll(() => mutations.find((m) => m.method === "DELETE")?.path)
    .toBe(`/firewall/blocks/${"b".repeat(32)}`)

  // An address on the tailnet with no live row — opened from a past hour —
  // is still private: the sheet offered it a block.
  await page.route("**/api/v1/connections/*", (route) =>
    json(route, {
      address: "100.64.9.9",
      private: true,
      sockets: [],
      closed: [],
      quality: connectionsWithQuality.quality,
      countersTruncated: false,
    }),
  )
  await page.goto("/network/connections/100.64.9.9")
  await expect(page.locator("[data-slot=host-identity]").first()).toContainText("not connected")
  await expect(page.getByText("No live socket at this read.")).toBeVisible()
  await expect(page.getByLabel("Where it connects")).toContainText("Not connected")
  await page.getByRole("button", { name: "Actions for 100.64.9.9" }).click()
  await expect(page.getByRole("menuitem", { name: "Reverse lookup" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Block at the firewall" })).toHaveCount(0)
})

test("the old ways in still land: ?peer= opens the address, ?q= and ?when= keep the list", async ({
  page,
}) => {
  await openMaturity(page, [])
  await page.goto("/network/connections?peer=198.51.100.23")
  await expect(page).toHaveURL(/\/network\/connections\/198\.51\.100\.23$/)
  await expect(page.getByLabel("Connections with 198.51.100.23", { exact: true })).toBeVisible()

  await visit(page, "/network/connections?q=5432")
  await expect(page.locator("[data-slot=choice-list] > [data-slot=choice-row]")).toHaveCount(2)

  await visit(page, "/network/connections?when=recorded")
  const recorded = page.getByLabel("Recorded connections")
  await expect(card(page, "198.51.100.23")).toContainText("2.0 GiB")
  await expect(recorded).toContainText("Sockets that opened and closed between two samples")
  await card(page, "203.0.113.200").getByRole("link", { name: "Open 203.0.113.200" }).click()
  await expect(page).toHaveURL(/\/network\/connections\/203\.0\.113\.200\?tab=past&hour=/)
  await openPageViews(page)
  await expect(page.getByRole("tab", { name: "A past hour" })).toHaveAttribute(
    "aria-selected",
    "true",
  )

  await page.goto("/network/connections/not-an-address")
  await expect(page.getByText("That is not an address")).toBeVisible()
})

test("an empty server keeps its readings and says nobody is connected", async ({ page }) => {
  await openMaturity(page, [], {
    "/connections": { total: 3, listening: 27, loopback: 3, peers: [] },
    "/firewall/blocks": [],
  })
  await visit(page, "/network/connections")
  // The three places stand where they always do, each with nobody on it.
  const readings = page.locator("[data-slot=connections-readings]")
  for (const place of ["The internet", "Tailnet", "Local networks"]) {
    await expect(readings).toContainText(place)
  }
  await expect(readings.getByText("Nobody", { exact: true })).toHaveCount(3)
  await expect(readings).toContainText("Nothing reached")
  await expect(page.getByText("No connections", { exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "What is listening" })).toBeVisible()
})

test("a read-only account reads the list and an address, with nothing it cannot use", async ({
  page,
}) => {
  await openMaturity(page, [], { "/auth/session": readOnly })
  await visit(page, "/network/connections")
  await expect(page.locator("[data-slot=page-view-controls]")).toHaveCount(0)
  await expect(page.getByRole("tab", { name: "A past hour" })).toHaveCount(0)
  await card(page, "198.51.100.23")
    .getByRole("button", { name: "Actions for 198.51.100.23" })
    .click()
  await expect(page.getByRole("menuitem", { name: "Who owns this address" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Block at the firewall" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(
    page.getByLabel("Blocks from this page").getByRole("button", { name: /Lift/ }),
  ).toHaveCount(0)

  const detail: string[] = []
  page.on("request", (r) => {
    if (/\/api\/v1\/(connections\/|network\/flows)/.test(r.url())) detail.push(r.url())
  })
  await page.goto("/network/connections/203.0.113.77")
  const reached = page.getByLabel("Where it connects")
  await expect(reached).toContainText("caddy")
  await expect(reached).toContainText("6 established")
  await expect(page.locator("[data-slot=page-view-controls]")).toHaveCount(0)
  await expect(page.getByRole("tab")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Block at the firewall" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Lift the block" })).toHaveCount(0)
  // The tuples and the history are an administrator's: not even asked for.
  expect(detail).toEqual([])
})

test("a first read that fails says so where the list would be, and can be tried again", async ({
  page,
}) => {
  await openMaturity(page, [])
  let fail = true
  await page.route("**/api/v1/connections", (route) =>
    fail
      ? json(route, { error: { code: "unavailable", message: "the table could not be read" } }, 503)
      : json(route, connectionsWithQuality),
  )
  await page.goto("/network/connections")
  const identity = page.locator("[data-slot=host-identity]").first()
  await expect(identity).toContainText("read failed")
  await expect(page.locator("[data-slot=connections-readings]")).toHaveCount(0)
  await expect(page.locator("[data-slot=error-state]")).toContainText("The table could not be read")
  // Nothing to filter, and a past hour is still a press away.
  await expect(page.getByRole("textbox", { name: "Filter connections" })).toHaveCount(0)
  await openPageViews(page)
  await expect(page.getByRole("tab", { name: "A past hour" })).toBeVisible()
  if (await page.locator("[data-slot=page-view-menu]").isVisible())
    await page.keyboard.press("Escape")
  fail = false
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(identity).toContainText("214 sockets")
  await expect(page.locator("[data-slot=connections-readings]")).toBeVisible()
  await expect(page.locator("[data-slot=choice-list] > [data-slot=choice-row]")).toHaveCount(8)
})

test("a recorded address returns to the selected hour and filter", async ({ page }) => {
  await openMaturity(page, [])
  await visit(page, "/network/connections?when=recorded&q=caddy")
  const recorded = page.getByLabel("Recorded connections")
  await recorded.getByRole("combobox", { name: "Which hour" }).click()
  await page.getByRole("option").nth(2).click()
  await expect(page).toHaveURL(/hour=/)
  const selected = page.url()
  const hour = new URL(selected).searchParams.get("hour")
  await recorded.getByRole("link", { name: "Open 198.51.100.23" }).click()
  await expect(page.getByLabel("Recorded sockets with 198.51.100.23")).toContainText("caddy")
  expect(new URL(page.url()).searchParams.get("hour")).toBe(hour)
  await page.goBack()
  await expect(page).toHaveURL(selected)
  await expect(recorded.getByRole("textbox", { name: "Filter connections" })).toHaveValue("caddy")
  await expect(recorded.getByRole("listitem")).toHaveCount(1)
})

for (const single of [false, true]) {
  test(`a failed socket history refresh preserves ${single ? "sockets" : "addresses"} at 320px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 720 })
    await page.clock.install()
    await openMaturity(page, [])
    let failed = false
    const scoped: string[] = []
    await page.route("**/api/v1/network/flows/**", (route) => {
      const params = new URL(route.request().url()).searchParams
      if (params.get("limit") !== (single ? "500" : "1000")) return route.fallback()
      scoped.push(params.get("address") ?? "all")
      return failed
        ? json(route, { error: { message: "Socket history timed out", retryable: true } }, 503)
        : json(route, { ...pastHourFlows, truncated: true })
    })
    await visit(
      page,
      single ? "/network/connections/198.51.100.23?tab=past" : "/network/connections?when=recorded",
    )
    const region = page.getByRole("region", {
      name: single ? "Recorded sockets" : "Recorded connections",
      exact: true,
    })
    await expect(region).toContainText("More rows were kept than are shown.")
    await expect(region.getByRole("listitem")).toHaveCount(2)
    await expect(region.getByRole("combobox", { name: "Which hour" })).toBeVisible()
    failed = true
    await page.clock.fastForward(60500)
    await expect(region).toContainText("Showing the last known socket history")
    await expect(region.getByRole("listitem")).toHaveCount(2)
    failed = false
    await region.getByRole("button", { name: "Refresh" }).click()
    await expect(region).not.toContainText("Showing the last known socket history")
    expect(scoped.length).toBeGreaterThanOrEqual(3)
    expect(new Set(scoped)).toEqual(new Set([single ? "198.51.100.23" : "all"]))
    expect(await region.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  })
}

test("socket history that is off offers the page that turns it on", async ({ page }) => {
  await openMaturity(page, [])
  await page.route("**/api/v1/network/flows/**", (route) =>
    json(route, { settings: { enabled: false }, rows: [], coverageHours: [], truncated: false }),
  )
  await visit(page, "/network/connections?when=recorded")
  const list = page.getByLabel("Recorded connections")
  await expect(list).toContainText("Socket history is off")
  await expect(list.getByRole("link", { name: "Turn on socket history" })).toHaveAttribute(
    "href",
    "/network/flows",
  )
  await expect(list.getByRole("combobox", { name: "Which hour" })).toBeVisible()

  await page.goto("/network/connections/198.51.100.23?tab=past")
  const sockets = page.getByLabel("Recorded sockets", { exact: true })
  await expect(sockets).toContainText("Socket history is off")
  await expect(sockets.getByRole("link", { name: "Turn on socket history" })).toHaveAttribute(
    "href",
    "/network/flows",
  )
})

test("an IPv6 address has a page, and narrow columns keep both of its ends", async ({ page }) => {
  const v6 = "2001:db8:85a3:8d3:1319:8a2e:370:7348"
  await openMaturity(page, [], {
    "/connections": {
      ...connectionsWithQuality,
      peers: [{ ...connectionsWithQuality.peers[0], address: v6 }, connectionsWithQuality.peers[1]],
    },
  })
  const asked: string[] = []
  await page.route("**/api/v1/connections/*", (route) => {
    asked.push(new URL(route.request().url()).pathname)
    return json(route, { ...peerDetail(), address: v6 })
  })
  await page.setViewportSize({ width: 390, height: 900 })
  await visit(page, "/network/connections")
  const row = card(page, "2001:db8")
  await expect(row.getByText("2001:db8…370:7348")).toBeVisible()
  await row.getByRole("link", { name: `Open ${v6}` }).click()
  await expect(page).toHaveURL(/\/network\/connections\/2001%3Adb8%3A85a3/)
  const identity = page.locator("[data-slot=host-identity]").first()
  await expect(identity).toContainText(v6)
  await expect.poll(() => asked).toContain(`/api/v1/connections/${encodeURIComponent(v6)}`)
  // On a phone the header is one row: an address longer than the row is the
  // last thing to give way, and ends before the command rather than run under it.
  // The name's box, which clips the address, not the address's own run of text.
  const name = await identity.locator("p", { hasText: v6 }).boundingBox()
  const command = await page.getByRole("button", { name: "Block at the firewall" }).boundingBox()
  expect(name!.x + name!.width).toBeLessThanOrEqual(command!.x)
  expect(Math.abs(command!.y + command!.height / 2 - (name!.y + name!.height / 2))).toBeLessThan(12)
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(0)
})

test("a block in the list opens its address, on two lines whatever it carries", async ({
  page,
}) => {
  await openMaturity(page, [], {
    "/firewall/blocks": [
      { ...blocksFixture[0], rulePresent: false },
      { ...blocksFixture[1], incidentRunId: undefined },
    ],
  })
  await visit(page, "/network/connections")
  const listed = page.getByLabel("Blocks from this page")
  await expect(listed).toContainText("its rule is no longer in the firewall")
  await risen(page)
  const heights = await listed
    .locator("[data-slot=row]")
    .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)))
  expect(heights).toHaveLength(2)
  // One height but for the hairline between them.
  expect(Math.abs(heights[0] - heights[1])).toBeLessThanOrEqual(1)
  await listed.getByRole("link", { name: "Open 203.0.113.77" }).click()
  await expect(page).toHaveURL(/\/network\/connections\/203\.0\.113\.77$/)
})

test("the list keeps every subject operable at twice the text size", async ({ page }) => {
  await openMaturity(page, [])
  await visit(page, "/network/connections")
  await doubleNetworkText(page)
  await expectNetworkSubjects(page)
})
