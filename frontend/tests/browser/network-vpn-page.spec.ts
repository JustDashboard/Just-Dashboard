import { doubleNetworkText, expectNetworkSubjects } from "./network-reflow"
import { choosePageView, openPageViews } from "./page-views"
import { expectNetworkDetail } from "./network-detail"
import { expect, test, type Page } from "@playwright/test"
import { admin, json, mockNetwork, vpn, type Mutation } from "./network-fixture"
import { history, now, openMaturity } from "./network-vpn-maturity-fixture"
import { expectPressBox } from "./press-box"
import { risen, stillFrame } from "./risen"

test.use({ viewport: { width: 1440, height: 900 } })

// The VPN page as the deployment pages read: the page's own line, one kind of
// VPN at a time as a view in the address, each on its own identity line, the
// tunnel's peers under it (a wiring picture until 0.9.22, #721), machines as cards of one height, the tailnet's
// offers on one save bar, and a tunnel's record on a page of its own.

/** An administrator whose session may not run destructive routes. */
const careful = {
  ...admin,
  capabilities: admin.capabilities.filter((capability) => capability !== "destructive"),
}

const archived = [
  {
    file: "wg1.conf.1790000000",
    name: "wg1",
    archivedAt: now() - 86400,
    listenPort: 51821,
    addresses: ["10.40.0.1/24"],
    endpoint: "203.0.113.20:51821",
    peers: 2,
    restorable: true,
  },
]

const identity = (page: Page, name: string) => page.getByRole("region", { name: `About ${name}` })
const kinds = (page: Page) => page.getByRole("tablist", { name: "Kinds of VPN" })
/** One kind of VPN, by the word on its tab. */
const kind = (page: Page, name: string) => choosePageView(page, new RegExp("^" + name))

/** Where a list's cards stand under its first one, and their heights, at rest. */
async function boxes(page: Page, list: string) {
  await risen(page)
  return page
    .getByRole("list", { name: list, exact: true })
    .locator("[data-slot=choice-row]")
    .evaluateAll((rows) => {
      const first = rows[0]?.getBoundingClientRect().top ?? 0
      return rows.map((row) => {
        const box = row.getBoundingClientRect()
        return { top: Math.round(box.top - first), height: Math.round(box.height) }
      })
    })
}

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.use({ viewport: { width, height: 900 } })

    test("the page opens on its own line, then one kind of VPN at a time", async ({ page }) => {
      await openMaturity(page, [])
      await page.goto("/network/vpn")
      // A single tunnel carries its own peer count on the WireGuard view.
      const own = identity(page, "the VPNs")
      await expect(own).toContainText("1 tunnel up, on the tailnet")
      await expect(own).not.toContainText("2 of 5")
      await expect(own).toContainText("4 of 6 online")
      // Nothing stands between the top of the page and that line, and the
      // kinds are the strip straight under it.
      await risen(page)
      const frame = await page.locator("[data-slot=page]").boundingBox()
      const top = await own.boundingBox()
      expect(top!.y - frame!.y).toBeLessThanOrEqual(40)
      // The same label sits in a row, the picker and its menu. The product
      // glyph belongs beside the VPN name even in the short phone trigger.
      const picker = page.locator("[data-slot=page-view-picker]")
      if (await picker.isVisible()) {
        const trigger = (await picker.boundingBox())!
        const mark = (await picker.locator("img").boundingBox())!
        expect(Math.abs(mark.y + mark.height / 2 - trigger.y - trigger.height / 2)).toBeLessThan(3)
      }
      await openPageViews(page)
      await expect(kinds(page).getByRole("tab")).toHaveText([
        /^WireGuard/,
        /^Tailscale/,
        /^Headscale/,
        "Log",
      ])
      await expect(kinds(page).getByRole("tab", { name: /^WireGuard/ })).toHaveAttribute(
        "aria-selected",
        "true",
      )
      if (await page.locator("[data-slot=page-view-picker]").isVisible())
        await page.keyboard.press("Escape")

      const line = identity(page, "wg0")
      await expect(line).toContainText("2 of 5 online")
      await expect(line).toContainText("3 need a look")
      await expect(line).toContainText("10.8.0.0/24")
      await expect(line).toContainText("UDP 51820")
      await expect(line).toContainText("moved 31.6 GB")
      await expect(line.getByRole("button", { name: "Add a device", exact: true })).toBeVisible()
      await expect(line.getByRole("button", { name: "wg0 actions" })).toBeVisible()
      await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
      // One kind at a time: the tailnet is not under the tunnel any more.
      const tailnet = page.getByRole("region", { name: "About this server on the tailnet" })
      await expect(tailnet).toHaveCount(0)
      await expect(page.getByLabel("Headscale nodes")).toHaveCount(0)

      await kind(page, "Tailscale")
      await expect(page).toHaveURL(/\/network\/vpn\?tab=tailscale$/)
      await expect(line).toHaveCount(0)
      await expect(own).toContainText("1 tunnel · 2 of 5 peers online")
      await expect(tailnet).toContainText("vps-edge-01.tail1234.ts.net")
      await expect(own).not.toContainText("4 of 6 online")
      await expect(tailnet).toContainText("4 of 6 online")
      await expect(tailnet).toContainText("ana@example.com")
      const draft = page.getByRole("textbox", { name: "A network to offer" })
      await draft.fill("10.90.0.0/24")
      await kind(page, "WireGuard")
      await expect(line).toContainText("2 of 5 online")
      await kind(page, "Tailscale")
      await expect(draft).toHaveValue("10.90.0.0/24")
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(0)
    })

    test("the tunnel's line stands in the same place while the page is read", async ({ page }) => {
      await mockNetwork(page)
      let answer: () => void = () => undefined
      const held = new Promise<void>((resolve) => (answer = resolve))
      await page.route("**/api/v1/network/vpn", async (route) => {
        await held
        await json(route, vpn)
      })
      await page.goto("/network/vpn")
      // The page's own line, then the tunnel's under the strip.
      const own = identity(page, "the VPNs")
      const line = page.locator("[data-layout=project]").nth(1)
      await expect(line).toBeVisible()
      await expect(page.locator("[data-slot=tunnel-peers][data-loading]")).toBeVisible()
      await risen(page)
      const ownBefore = await own.boundingBox()
      const strip = await page.locator("[data-slot=page-view-controls]").boundingBox()
      const before = await line.boundingBox()
      const peers = await page.locator("[data-slot=tunnel-peers]").first().boundingBox()

      answer()
      await expect(identity(page, "wg0")).toContainText("online")
      await risen(page)
      expect(await own.boundingBox()).toEqual(ownBefore)
      expect((await page.locator("[data-slot=page-view-controls]").boundingBox())!.y).toBe(strip!.y)
      const after = await identity(page, "wg0").boundingBox()
      expect(after!.y).toBe(before!.y)
      expect(after!.x).toBe(before!.x)
      const drawn = await page.locator("[data-slot=tunnel-peers]").first().boundingBox()
      expect(drawn!.y).toBe(peers!.y)
    })

    test("machines are cards of one height, with and without a reading", async ({ page }) => {
      await openMaturity(page, [])
      await page.goto("/network/vpn?tab=tailscale")
      await expect(page.getByRole("list", { name: "Tailnet machines" })).toContainText("old-laptop")
      const rows = await boxes(page, "Tailnet machines")
      expect(rows).toHaveLength(6)
      // ana-macbook moved traffic over a direct path; old-laptop has neither.
      expect(new Set(rows.map((row) => row.height)).size).toBe(1)
      const steps = rows.slice(1).map((row, i) => row.top - rows[i].top)
      expect(new Set(steps).size).toBe(1)
      await expect(page.locator("[data-slot=table-container]")).toHaveCount(0)

      // Narrowing the list leaves the rows that stay where the first ones were.
      await page.getByRole("button", { name: /^Offline/ }).click()
      const offline = await boxes(page, "Tailnet machines")
      expect(offline).toHaveLength(2)
      expect(offline[0]).toEqual(rows[0])
      expect(offline[1]).toEqual(rows[1])
    })
  })
}

test.describe("VPN on a small phone", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 800 } })

  for (const width of [320, 360, 390, 430, 820]) {
    test(`only the tapped subnet is withdrawn and Keep restores the same draft at ${width}px`, async ({
      page,
    }) => {
      const mutations: Mutation[] = []
      await openMaturity(page, mutations)
      await page.goto("/network/vpn?tab=tailscale")
      const routes = page.getByRole("list", { name: "Offered subnet routes" })
      const prefixes = ["10.0.4.0/24", "192.168.60.0/24"]
      await page.setViewportSize({ width, height: 830 })
      await routes.evaluate((list) => list.scrollIntoView({ block: "center" }))
      for (const prefix of prefixes) {
        const stop = routes.getByRole("button", { name: `Stop offering ${prefix}` })
        const keep = routes.getByRole("button", { name: `Keep offering ${prefix}` })
        await expectPressBox(stop)
        const box = (await stop.boundingBox())!
        const edge = box.y + box.height / 2 + (prefix === prefixes[0] ? 21 : -21)
        await page.touchscreen.tap(box.x + box.width / 2, edge)
        await expect(keep).toBeVisible()
        await expect(routes.getByRole("button", { name: /^Keep offering/ })).toHaveCount(1)
        await expect(keep.locator("..")).toContainText(prefix)
        await expectPressBox(keep)
        await keep.tap()
        await expect(stop).toBeVisible()
        await expect(page.getByRole("region", { name: "Save changes" })).toHaveCount(0)
      }
      expect(mutations.filter((m) => m.method !== "GET")).toEqual([])
    })
  }

  test("a direct refresh reads VPN without opening the tunnel's menu", async ({ page }) => {
    const mutations: Mutation[] = []
    await mockNetwork(page, mutations)
    await page.goto("/network/vpn")
    await expect(identity(page, "wg0")).toContainText("online")
    const refresh = identity(page, "the VPNs").getByRole("button", { name: "Refresh VPN" })
    await expectPressBox(refresh)
    const read = page.waitForRequest("**/api/v1/network/vpn", { timeout: 5000 })
    await refresh.tap()
    expect((await read).method()).toBe("GET")
    await expect(page.getByRole("menu")).toHaveCount(0)
    expect(mutations).toEqual([])
  })

  for (const path of ["/network/vpn", "/network/vpn/wg0"]) {
    test(`peer addresses and both totals fit their cards on ${path}`, async ({ page }) => {
      await mockNetwork(page)
      await page.goto(path)
      const rows = page.locator("[data-slot=tunnel-peers] [data-slot=choice-row]")
      await expect(rows).toHaveCount(5)
      await expect(rows.getByRole("link")).toHaveCount(5)
      const tablet = rows.filter({ hasText: "Tablet" })
      await expect(tablet).toContainText("10.8.0.4/32")
      await expect(tablet).toContainText("↓ 19.1 MB ↑ 381.5 MB")
      await stillFrame(page)
      // A page without horizontal scroll can still cut a number mid-unit.
      const cards = await rows.evaluateAll((items) =>
        items.map((row) => ({
          height: row.getBoundingClientRect().height,
          clipped: [row, ...row.querySelectorAll(".truncate")].some(
            (box) => box.scrollWidth > box.clientWidth + 1,
          ),
        })),
      )
      expect(cards.some((card) => card.clipped)).toBe(false)
      expect(new Set(cards.map((card) => card.height)).size).toBe(1)
      await tablet.getByText("↑ 381.5 MB").tap()
      await expect(page).toHaveURL(/\/network\/vpn\/wg0\/peers\/3$/)
    })
  }
})

test("a tunnel's peers wait on the rows the last visit had", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page)
  await page.goto("/network/vpn")
  await expect(identity(page, "wg0")).toContainText("online")
  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
  const peers = page.locator("[data-slot=tunnel-peers]").first()
  await risen(page)
  const read = await peers.boundingBox()

  await page.unrouteAll({ behavior: "ignoreErrors" })
  await mockNetwork(page)
  let answer: () => void = () => undefined
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route("**/api/v1/network/vpn", async (route) => {
    await held
    await json(route, vpn)
  })
  await page.reload()
  await expect(page.locator("[data-slot=tunnel-peers][data-loading]")).toBeVisible()
  await risen(page)
  const waiting = await peers.boundingBox()
  expect(waiting?.height).toBe(read?.height)
  answer()
  await expect(identity(page, "wg0")).toContainText("online")
  await risen(page)
  expect(await peers.boundingBox()).toEqual(waiting)
})

test("what needs a look is a mark on the peer it is about, and a sentence on its page", async ({
  page,
}) => {
  await openMaturity(page, [])
  await page.goto("/network/vpn")
  await expect(page.getByRole("note", { name: "Office findings" })).toHaveText(
    "handshake stale · past its budget",
  )
  await expect(page.getByRole("note", { name: "Backup server findings" })).toHaveText(
    "transport inside a tunnel",
  )
  await expect(page.locator("[data-slot=peer-finding-mark]")).toHaveCount(2)
  await expect(page.getByText(/things? on wg0 needs? a look/)).toHaveCount(0)
  await page.getByRole("link", { name: "Open Backup server" }).click()
  await expect(page).toHaveURL(/\/network\/vpn\/wg0\/peers\/5$/)
  await expect(page.getByLabel("Backup server findings")).toContainText(
    "goes into the WireGuard device wg0",
  )
  await expect(identity(page, "Backup server")).toContainText("Needs a look")
})

function tunnelWithPhones(count: number) {
  const base = vpn.wireguard.interfaces[0]
  const phones = Array.from({ length: count }, (_, i) => ({
    ...base.peers[0],
    id: 20 + i,
    name: `Phone ${i + 1}`,
    publicKey: `PhoneKey${i}AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=`,
    address: `10.8.0.${50 + i}/32`,
  }))
  return { ...base, peers: [...phones, ...base.peers.filter((p) => p.kind === "site")] }
}

test("a long column draws six peers and sends the rest to the tunnel's page, which draws them all", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const crowded = tunnelWithPhones(9)
  await mockNetwork(page, [], {
    overrides: {
      "/network/vpn": { ...vpn, wireguard: { ...vpn.wireguard, interfaces: [crowded] } },
    },
  })
  await page.goto("/network/vpn")
  const devices = page.getByRole("region", { name: "Devices" })
  await expect(devices.getByRole("link", { name: /^Open Phone/ })).toHaveCount(6)
  await expect(devices).toContainText("3 more")
  await devices.getByRole("link", { name: "3 more" }).click()
  await expect(page).toHaveURL(/\/network\/vpn\/wg0$/)
  await expect(
    page.getByRole("region", { name: "Devices" }).getByRole("link", { name: /^Open Phone/ }),
  ).toHaveCount(9)
  // Adding one is the tunnel line's command; the picture's own add node went with it in 0.9.22.
  await expect(page.getByRole("button", { name: "Add a device" })).toHaveCount(1)
  const site = page
    .getByRole("list", { name: "Sites on wg0" })
    .getByRole("link", { name: "Open Office" })
  await expect(site).toHaveAttribute("href", "/network/vpn/wg0/peers/4")
  await stillFrame(page)
  await site.scrollIntoViewIfNeeded()
  await expect(site).toBeInViewport({ ratio: 1 })
  const position = await site.boundingBox()
  await site.click()
  await expect(identity(page, "Office")).toBeVisible()
  await page.goBack()
  await expect(site).toBeFocused()
  await expect(site).toBeInViewport()
  await risen(page)
  expect((await site.boundingBox())!.y).toBeCloseTo(position!.y, 0)
})

test("desktop Back restores the device and scroll position only on its own tunnel", async ({
  page,
}) => {
  const wg0 = tunnelWithPhones(24)
  const wg1 = { ...wg0, name: "wg1" }
  await mockNetwork(page, [], {
    overrides: {
      "/network/vpn": { ...vpn, wireguard: { ...vpn.wireguard, interfaces: [wg0, wg1] } },
    },
  })
  await page.goto("/network/vpn/wg0")
  const device = page.getByRole("link", { name: "Open Phone 20", exact: true })
  const top = () => page.locator("[data-detail-scroll]").evaluate((body) => body.scrollTop)
  await expect(device).toBeVisible()
  await stillFrame(page)
  await device.scrollIntoViewIfNeeded()
  await expect(device).toBeInViewport({ ratio: 1 })
  const offset = await top()
  expect(offset).toBeGreaterThan(0)
  await device.click()
  await expect(identity(page, "Phone 20")).toBeVisible()
  await page.goBack()
  await expect(device).toBeFocused()
  await expect.poll(top).toBe(offset)
  await expect(device).toBeInViewport({ ratio: 1 })

  // The same peer names and IDs on a different tunnel must not restore this list's place.
  await page.goto("/network/vpn/wg1")
  await expect(page.getByRole("list", { name: "Devices on wg1" })).toBeVisible()
  await stillFrame(page)
  expect(await top()).toBe(0)
  await expect(device).not.toBeFocused()
})

test("a tunnel's menu takes it down, brings it up and removes it, each after its confirmation", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockNetwork(page, mutations)
  await page.goto("/network/vpn")
  const menu = page.getByRole("button", { name: "wg0 actions" })
  await menu.click()
  await expect(page.getByRole("menuitem")).toHaveText([
    "Join a site",
    "History",
    "Take down",
    "Create another tunnel",
    "Remove",
  ])
  await page.getByRole("menuitem", { name: "Take down" }).click()
  expect(mutations).toEqual([])
  await page.getByRole("button", { name: "Take down", exact: true }).click()
  await expect.poll(() => mutations.at(-1)?.path).toBe("/network/vpn/wireguard/wg0/down")

  await menu.click()
  await page.getByRole("menuitem", { name: "Remove" }).click()
  await expect(page.getByRole("dialog")).toContainText("moved aside rather than deleted")
  await page.getByRole("button", { name: "Remove", exact: true }).click()
  await expect
    .poll(() => mutations.at(-1))
    .toMatchObject({ method: "DELETE", path: "/network/vpn/wireguard/wg0" })

  await menu.click()
  await page.getByRole("menuitem", { name: "Join a site" }).click()
  await expect(page.getByRole("dialog", { name: "Join a site" })).toContainText("wg0 · 10.8.0.0/24")
  await page.keyboard.press("Escape")

  await menu.click()
  await page.getByRole("menuitem", { name: "Create another tunnel" }).click()
  await expect(page.getByRole("dialog", { name: "Create WireGuard tunnel" })).toBeVisible()
})

test("a device keeps its tunnel and draft when cancelling a nested discard", async ({ page }) => {
  const mutations: Mutation[] = []
  await page.setViewportSize({ width: 390, height: 844 })
  await mockNetwork(page, mutations)
  await page.goto("/network/vpn")
  const launcher = page.getByRole("button", { name: "Add a device", exact: true })
  await launcher.click()
  const form = page.getByRole("dialog", { name: "Add a device" })
  await expect(form).toContainText("wg0 · 10.8.0.0/24")
  const name = form.getByLabel("Name", { exact: true })
  await name.fill("Courier")
  await name.press("Escape")
  const discard = page
    .getByRole("alertdialog")
    .or(page.getByRole("dialog", { name: "Discard changes?" }))
  await expect(discard).toContainText("Courier on wg0")
  await discard.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(name).toBeFocused()
  await expect(name).toHaveValue("Courier")
  await form.getByRole("button", { name: "Cancel", exact: true }).click()
  await discard.getByRole("button", { name: "Discard", exact: true }).click()
  await expect(form).toHaveCount(0)
  await expect(launcher).toBeFocused()
  expect(mutations).toEqual([])
})

for (const width of [390, 1440]) {
  test(`a device without recorded routes only asks to discard real edits at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    const writes: Mutation[] = []
    await mockNetwork(page, writes)
    await page.goto("/network/vpn/wg0/peers/1")
    const edit = page
      .getByRole("region", { name: "About Ana's phone" })
      .getByRole("button", { name: "Edit", exact: true })
    const dialog = page.getByRole("dialog", { name: "Edit Ana's phone" })
    const name = dialog.getByLabel("Name", { exact: true })
    const discard = page.getByRole("dialog", { name: "Discard changes?" })
    await edit.click()
    await expect(name).toHaveValue("Ana's phone")
    await name.press("Escape")
    await expect(dialog).toHaveCount(0)
    await expect(discard).toHaveCount(0)
    await expect(edit).toBeFocused()

    await edit.click()
    await name.fill("Travel phone")
    await name.press("Escape")
    await expect(discard).toBeVisible()
    await discard.getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(name).toHaveValue("Travel phone")
    await name.fill("Ana's phone")
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(edit).toBeFocused()
    expect(writes).toEqual([])
  })
}

test("a tunnel that is down offers to bring it up", async ({ page }) => {
  const mutations: Mutation[] = []
  const down = { ...vpn.wireguard.interfaces[0], up: false }
  await mockNetwork(page, mutations, {
    overrides: { "/network/vpn": { ...vpn, wireguard: { ...vpn.wireguard, interfaces: [down] } } },
  })
  await page.goto("/network/vpn")
  await expect(identity(page, "wg0")).toContainText("Down")
  await page.getByRole("button", { name: "wg0 actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Take down" })).toHaveCount(0)
  await page.getByRole("menuitem", { name: "Bring up" }).click()
  await expect.poll(() => mutations.at(-1)?.path).toBe("/network/vpn/wireguard/wg0/up")
})

test("a tunnel written by hand says so and offers nothing that would change it", async ({
  page,
}) => {
  const foreign = { ...vpn.wireguard.interfaces[0], managed: false }
  await mockNetwork(page, [], {
    overrides: {
      "/network/vpn": { ...vpn, wireguard: { ...vpn.wireguard, interfaces: [foreign] } },
    },
  })
  await page.goto("/network/vpn")
  const line = identity(page, "wg0")
  await expect(line).toContainText("written by hand")
  await expect(line.getByRole("button", { name: "Add a device" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Add a device" })).toHaveCount(0)
  await expect(page.getByRole("switch", { name: "wg0 as an exit node" })).toHaveCount(0)
  await page.getByRole("button", { name: "wg0 actions" }).click()
  await expect(page.getByRole("menuitem")).toHaveText(["History", "Create another tunnel"])
})

test("an administrator without the destructive capability sees no control it would be refused", async ({
  page,
}) => {
  await openMaturity(page, [])
  await mockSession(page, careful)
  await page.goto("/network/vpn")
  await page.getByRole("button", { name: "wg0 actions" }).click()
  await expect(page.getByRole("menuitem")).toHaveText([
    "Join a site",
    "History",
    "Create another tunnel",
  ])
  await page.keyboard.press("Escape")
  // Offers can be added; taking one back is the destructive half.
  await kind(page, "Tailscale")
  await expect(page.getByRole("button", { name: /^Stop offering/ })).toHaveCount(0)
  await expect(page.getByRole("radio", { name: "Off", exact: true })).toBeDisabled()
  await expect(page.getByRole("textbox", { name: "A network to offer" })).toBeEnabled()
  await kind(page, "WireGuard")

  await page.getByRole("link", { name: "Open Office" }).click()
  await expect(page).toHaveURL(/\/network\/vpn\/wg0\/peers\/4$/)
  const line = identity(page, "Office")
  await expect(line.getByRole("button", { name: "Edit", exact: true })).toBeVisible()
  // Remove is the only verb behind the menu, and it is a destructive route.
  await expect(line.getByRole("button", { name: "More actions for Office" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Show QR code" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Forget the saved copy" })).toHaveCount(0)
  await page.getByRole("tab", { name: "Traffic" }).click()
  await expect(page.getByLabel("Office budget", { exact: true })).toContainText("3.0 GB of 2.0 GB")
  await expect(page.getByRole("button", { name: "Clear the budget" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Set budget" })).toBeVisible()
})

test("a session opened through Just Hub is offered nothing the server refuses it", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  // The account's own list of sessions says how the one in use was made.
  await openMaturity(page, mutations, {
    "/network/vpn/archive": archived,
    "/account/sessions": [
      {
        id: "fixture-hub-session",
        userId: 1,
        authMethod: "hub",
        hubUser: "ana",
        twoFactorPassed: true,
        ip: "100.64.0.9",
        userAgent: "fixture",
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        current: true,
      },
    ],
  })
  await page.goto("/network/vpn")
  const line = identity(page, "wg0")
  await expect(line).toContainText("online")
  // A new peer, a change to one and a peer's configuration are refused such a session.
  await expect(page.getByRole("button", { name: "Add a device" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Join a site" })).toHaveCount(0)
  await page.getByRole("button", { name: "wg0 actions" }).click()
  await expect(page.getByRole("menuitem")).toHaveText([
    "History",
    "Take down",
    "Create another tunnel",
    "Remove",
  ])
  await page.keyboard.press("Escape")

  // A peer still opens, to be read, budgeted and removed.
  await page.getByRole("link", { name: "Open Office" }).click()
  await expect(page).toHaveURL(/\/network\/vpn\/wg0\/peers\/4$/)
  const peerLine = identity(page, "Office")
  await expect(peerLine.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0)
  await peerLine.getByRole("button", { name: "More actions for Office" }).click()
  await expect(page.getByRole("menuitem")).toHaveText(["Remove"])
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: "Show QR code" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Save Linux kill-switch file" })).toHaveCount(0)
  await expect(page.locator("[data-slot=page]")).toContainText(
    "shown to a session signed in on this server itself",
  )
  await page.goto("/network/vpn")

  // Restoring a tunnel lets its peers' keys back: it is read, and not offered.
  const removed = page.getByRole("list", { name: "Archived tunnels" })
  await expect(removed).toContainText("wg1")
  await expect(removed.getByRole("button", { name: "Restore wg1" })).toHaveCount(0)
  await page.goto("/network/vpn/wg1")
  await expect(identity(page, "wg1")).toContainText("Removed")
  await expect(page.getByRole("button", { name: "Restore wg1" })).toHaveCount(0)
  expect(mutations.filter((m) => m.method !== "GET")).toEqual([])
})

/** The same page for another account: the session route answers before the fixture's. */
async function mockSession(page: Page, session: typeof admin) {
  await page.route("**/api/v1/auth/session", (route) => json(route, session))
}

test("tunnel History asks before leaving a hidden Tailscale draft", async ({ page }) => {
  const mutations: Mutation[] = []
  await openMaturity(page, mutations)
  await page.goto("/network/vpn?tab=tailscale")
  const draft = page.getByRole("textbox", { name: "A network to offer" })
  await draft.fill("10.99.0.0/24")
  const leave = page.getByRole("dialog", { name: "Unsaved changes" })
  const openHistory = async () => {
    await kind(page, "WireGuard")
    await page.getByRole("button", { name: "wg0 actions" }).click()
    await page.getByRole("menuitem", { name: "History" }).click()
    await expect(leave).toContainText("Tailscale offers")
    await expect(page).toHaveURL(/\/network\/vpn$/)
  }
  await openHistory()
  await leave.getByRole("button", { name: "Keep editing" }).click()
  await kind(page, "Tailscale")
  await expect(draft).toHaveValue("10.99.0.0/24")
  await openHistory()
  await leave.getByRole("button", { name: "Discard and go on" }).click()
  await expect(page).toHaveURL(/\/network\/vpn\/wg0\?tab=history$/)
  await expect(page.getByLabel("wg0 lifecycle")).toContainText("Created")
  expect(mutations.filter((m) => m.method !== "GET")).toEqual([])
})

test("a failed Tailscale poll keeps the last offers and reconciles the draft on recovery", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockNetwork(page, mutations)
  let reading = vpn
  await page.route("**/api/v1/network/vpn", (route) => json(route, reading))
  await page.goto("/network/vpn?tab=tailscale")
  const draft = page.getByRole("textbox", { name: "A network to offer" })
  const refresh = page.getByRole("button", { name: "Refresh VPN" })
  const bar = page.getByRole("region", { name: "Save changes" })
  const save = bar.getByRole("button", { name: /^Save/ })
  await draft.fill("10.99.0.0/24")
  await page.getByRole("button", { name: "Stop offering 10.0.4.0/24" }).click()
  await expect(bar).toContainText("2 unsaved changes")

  const failed = {
    ...vpn.tailscale,
    error: "Could not read Tailscale status",
    prefsReadable: false,
    prefs: { ...vpn.tailscale.prefs, advertiseRoutes: [], advertisingExitNode: false },
  }
  reading = { ...vpn, tailscale: failed }
  await refresh.click()
  await expect(page.getByText("Tailscale could not be read")).toBeVisible()
  await expect(draft).toHaveValue("10.99.0.0/24")
  await expect(page.getByRole("button", { name: "Keep offering 10.0.4.0/24" })).toBeVisible()
  await expect(page.getByRole("radio", { name: "Offered" })).toBeChecked()
  await expect(bar).toContainText("2 unsaved changes")
  await expect(save).toBeDisabled()
  await draft.press("Enter")
  expect(mutations).toEqual([])

  const recovered = {
    ...vpn.tailscale,
    prefs: { ...vpn.tailscale.prefs, advertiseRoutes: ["10.0.4.0/24", "10.0.5.0/24"] },
  }
  reading = { ...vpn, tailscale: recovered }
  await refresh.click()
  await expect(page.getByText("Tailscale could not be read")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Stop offering 10.0.5.0/24" })).toBeVisible()
  await expect(draft).toHaveValue("10.99.0.0/24")
  await expect(bar).toContainText("2 unsaved changes")
  await expect(save).toBeEnabled()
  expect(mutations).toEqual([])
  await save.click()
  await expect(draft).toHaveValue("")
  expect(mutations).toEqual([
    {
      method: "POST",
      path: "/network/vpn/tailscale",
      body: { advertiseRoutes: ["10.0.5.0/24", "10.99.0.0/24"] },
    },
  ])
})

test("the tailnet's offers are edited, counted on the save bar and written in one request", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await openMaturity(page, mutations)
  await page.goto("/network/vpn?tab=tailscale")
  const form = page.getByRole("form", { name: "Tailscale offers" })
  const bar = page.getByRole("region", { name: "Save changes" })
  await expect(bar).toHaveCount(0)
  await expect(form.getByRole("radio", { name: "Offered" })).toBeChecked()

  await form.getByRole("radio", { name: "Off", exact: true }).click()
  await expect(bar).toContainText("1 unsaved change")
  await form.getByRole("button", { name: "Stop offering 10.0.4.0/24" }).click()
  await expect(form.getByRole("list", { name: "Offered subnet routes" })).toContainText(
    "withdrawn on save",
  )
  await form.getByRole("textbox", { name: "A network to offer" }).fill("10.99.0.0/24")
  await expect(bar).toContainText("3 unsaved changes")
  await expect(bar).toContainText("Applies immediately")
  expect(mutations.filter((m) => m.method !== "GET")).toEqual([])

  // A look at the tunnels does not throw the draft away.
  await kind(page, "WireGuard")
  await expect(identity(page, "wg0")).toBeVisible()
  await expect(form).toBeHidden()
  await expect(bar).toContainText("3 unsaved changes")
  await kind(page, "Tailscale")
  await expect(form.getByRole("textbox", { name: "A network to offer" })).toHaveValue(
    "10.99.0.0/24",
  )

  // A withdrawal marked by mistake is taken back before anything is sent.
  await form.getByRole("button", { name: "Keep offering 10.0.4.0/24" }).click()
  await expect(bar).toContainText("2 unsaved changes")
  await form.getByRole("button", { name: "Stop offering 192.168.60.0/24" }).click()

  await bar.getByRole("button", { name: /^Save/ }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/network/vpn/tailscale")?.body)
    .toEqual({ advertiseExitNode: false, advertiseRoutes: ["10.0.4.0/24", "10.99.0.0/24"] })
  expect(mutations.filter((m) => m.path === "/network/vpn/tailscale")).toHaveLength(1)
  await expect(form.getByRole("textbox", { name: "A network to offer" })).toHaveValue("")
  // What was saved stays on screen until the page reads it back.
  await expect(form.getByRole("radio", { name: "Off", exact: true })).toBeChecked()
  await expect(form.getByRole("list", { name: "Offered subnet routes" })).toContainText(
    "10.99.0.0/24",
  )
  await expect(bar).toHaveCount(0, { timeout: 10_000 })
})

test("a route that is no network holds the save, and Discard puts the offers back", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await openMaturity(page, mutations)
  await page.goto("/network/vpn?tab=tailscale")
  const form = page.getByRole("form", { name: "Tailscale offers" })
  const bar = page.getByRole("region", { name: "Save changes" })
  const draft = form.getByRole("textbox", { name: "A network to offer" })
  await draft.fill("office")
  await expect(form.getByText("Use a network such as 10.0.4.0/24.")).toBeVisible()
  await expect(form.getByRole("button", { name: "Offer it" })).toBeDisabled()
  await expect(bar.getByRole("button", { name: /^Save/ })).toBeDisabled()
  await kind(page, "WireGuard")
  await expect(form).toBeHidden()
  await bar.getByRole("button", { name: /Fix .*A network to offer/ }).click()
  await expect(kinds(page).getByRole("tab", { name: /^Tailscale/ })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(page).toHaveURL(/\/network\/vpn\?tab=tailscale$/)
  await expect(draft).toBeFocused()
  await expect(draft).toHaveValue("office")
  await draft.fill("0.0.0.0/0")
  await expect(form.getByText("Every address is the exit node, not a subnet route.")).toBeVisible()
  await form.getByRole("radio", { name: "Off", exact: true }).click()
  await bar.getByRole("button", { name: "Discard" }).click()
  await expect(draft).toHaveValue("")
  await expect(form.getByRole("radio", { name: "Offered" })).toBeChecked()
  await expect(bar).toHaveCount(0)
  expect(mutations.filter((m) => m.method !== "GET")).toEqual([])
})

test("a Tailscale waiting to be signed in says so and offers the address it waits at", async ({
  page,
}) => {
  await mockNetwork(page, [], {
    overrides: {
      "/network/vpn": {
        ...vpn,
        tailscale: {
          ...vpn.tailscale,
          running: false,
          backendState: "NeedsLogin",
          authUrl: "https://login.tailscale.example/a/abc123",
          self: null,
          peers: [],
          tailnet: "",
        },
      },
    },
  })
  await page.goto("/network/vpn?tab=tailscale")
  // The page's own line says it too, whichever view is open.
  await expect(identity(page, "the VPNs")).toContainText("off the tailnet")
  const line = page.getByRole("region", { name: "About this server on the tailnet" })
  await expect(line).toContainText("Needs sign-in")
  await expect(line).not.toContainText("NeedsLogin")
  await expect(line.getByRole("link", { name: "Sign in" })).toHaveAttribute(
    "href",
    "https://login.tailscale.example/a/abc123",
  )
  // A daemon that is not running knows no machine: no empty list claims the tailnet has none.
  await expect(page.getByText("No other machine on this tailnet")).toHaveCount(0)
  await expect(page.getByRole("radio", { name: "Offered" })).toBeDisabled()
})

test("a tailnet with nobody else on it says so in one designed block", async ({ page }) => {
  await mockNetwork(page, [], {
    overrides: { "/network/vpn": { ...vpn, tailscale: { ...vpn.tailscale, peers: [] } } },
  })
  await page.goto("/network/vpn?tab=tailscale")
  const empty = page
    .locator("[data-slot=empty-state]")
    .filter({ hasText: "No other machine on this tailnet" })
  await expect(empty).toBeVisible()
  await expect(empty.getByRole("link", { name: "tailscale.com/download" })).toBeVisible()
})

test("a read that fails says the page was not read and offers it again", async ({ page }) => {
  await mockNetwork(page)
  let fail = true
  await page.route("**/api/v1/network/vpn", (route) =>
    fail
      ? json(route, { error: { code: "unavailable", message: "VPN state unavailable" } }, 503)
      : json(route, vpn),
  )
  await page.goto("/network/vpn")
  await expect(identity(page, "the VPNs").getByText("Not read", { exact: true })).toBeVisible()
  await expect(page.getByText("VPN state unavailable")).toBeVisible()
  fail = false
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(identity(page, "wg0")).toContainText("online")
})

test.describe("a tunnel's own page", () => {
  test("the name and the menu's History lead to it, and the address carries the view", async ({
    page,
  }) => {
    await openMaturity(page, [], { "/network/vpn/archive": archived })
    await page.goto("/network/vpn")
    await page.getByRole("button", { name: "wg0 actions" }).click()
    await page.getByRole("menuitem", { name: "History" }).click()
    await expect(page).toHaveURL(/\/network\/vpn\/wg0\?tab=history$/)
    await expect(page.getByRole("tab", { name: /^History/ })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    const lifecycle = page.getByLabel("wg0 lifecycle")
    await expect(lifecycle).toContainText("Created")
    await expect(lifecycle).toContainText("rolled back")

    await page.locator("[data-slot=page-context]").getByRole("link", { name: "VPN" }).click()
    await expect(page).toHaveURL(/\/network\/vpn$/)
    await identity(page, "wg0").getByRole("link", { name: "wg0" }).click()
    await expect(page).toHaveURL(/\/network\/vpn\/wg0$/)
    await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    // The peers, the exit and the endpoint are under the line.
    await expect(page.getByRole("link", { name: "Open Office" })).toBeVisible()
    await expect(page.getByRole("switch", { name: "wg0 as an exit node" })).toBeChecked()
    await expect(page.getByRole("button", { name: "Check endpoint" })).toBeVisible()

    await page.getByRole("tab", { name: "Traffic" }).click()
    await expect(page).toHaveURL(/\/network\/vpn\/wg0\?tab=traffic$/)
    await expect(page.getByText("wg0 · every peer · 24h")).toBeVisible()
    await expect(page.locator("[data-slot=rank-row]").first()).toContainText("Ana's phone")
    await page.getByRole("button", { name: "Open Ana's phone" }).click()
    await expect(page).toHaveURL(/\/network\/vpn\/wg0\/peers\/1$/)
    await expect(identity(page, "Ana's phone")).toContainText("10.8.0.2/32")
  })

  test("a tunnel keeps the full width and its history even with archived tunnels", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openMaturity(page, [], { "/network/vpn/archive": archived })
    await page.goto("/network/vpn/wg0?tab=history")
    await expect(identity(page, "wg0")).toContainText("2 of 5 online")
    await expect(page.getByRole("tab", { name: /^History/ })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    const back = await expectNetworkDetail(page, "tunnel", "VPN")
    await back.click()
    await expect(page).toHaveURL(/\/network\/vpn$/)
  })

  test("a removed tunnel keeps its record and is restored from its page", async ({ page }) => {
    const mutations: Mutation[] = []
    await openMaturity(page, mutations, {
      "/network/vpn/archive": archived,
      "/network/vpn/wireguard/wg1/history": { ...history(), iface: "wg1" },
    })
    await page.route("**/api/v1/network/vpn/archive/*/restore", (route) => {
      mutations.push({ method: "POST", path: new URL(route.request().url()).pathname, body: null })
      return json(route, {
        interface: { ...vpn.wireguard.interfaces[0], name: "wg1" },
        warnings: [],
        firewall: { opened: true },
      })
    })
    await page.goto("/network/vpn")
    await page.getByRole("link", { name: "Open wg1's history" }).click()
    await expect(page).toHaveURL(/\/network\/vpn\/wg1\?tab=history$/)
    const line = identity(page, "wg1")
    await expect(line).toContainText("Removed")
    await expect(line).toContainText("udp 51821 · 10.40.0.1/24 · 2 peers")
    await expect(page.getByLabel("wg1 lifecycle")).toContainText("Created")
    const views = page.getByRole("tablist", { name: "Views of wg1" })
    await expect(views).toHaveAttribute("aria-orientation", "vertical")
    await expect(views.getByRole("tab", { name: "Overview" })).toHaveCount(0)
    await expect(views.getByRole("tab")).toHaveCount(2)
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.locator("[data-slot=page-view-picker]")).toContainText("History")
    await choosePageView(page, "Traffic")
    await expect(page).toHaveURL(/\/network\/vpn\/wg1\?tab=traffic$/)
    await choosePageView(page, /^History/)
    await expect(page.getByLabel("wg1 lifecycle")).toContainText("Created")
    await page.setViewportSize({ width: 1440, height: 900 })
    await line.getByRole("button", { name: "Restore wg1" }).click()
    await page.getByRole("button", { name: "Restore", exact: true }).click()
    await expect
      .poll(() => mutations.find((m) => m.path.endsWith("/restore"))?.path)
      .toBe("/api/v1/network/vpn/archive/wg1.conf.1790000000/restore")
  })

  test("a name no tunnel answers to says so, with the way back", async ({ page }) => {
    await openMaturity(page, [], {
      "/network/vpn/wireguard/wg9/history": { ...history(), iface: "wg9", points: [], events: [] },
    })
    await page.goto("/network/vpn/wg9")
    await expect(page.getByText("No tunnel named wg9 on this server")).toBeVisible()
    await page.getByRole("link", { name: "Back to the VPN" }).click()
    await expect(page).toHaveURL(/\/network\/vpn$/)
  })

  test("it is an administrator's, and reads nothing for anybody else", async ({ page }) => {
    let reads = 0
    await mockNetwork(page, [], {
      session: { ...admin, capabilities: ["read"] } as typeof admin,
    })
    await page.route("**/api/v1/network/vpn**", async (route) => {
      reads++
      await json(route, {})
    })
    await page.goto("/network/vpn/wg0")
    await expect(page.getByText("VPN needs an administrator")).toBeVisible()
    expect(reads).toBe(0)
  })

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 } })
    test("it is one pane that scrolls as a whole, with nothing cut off sideways", async ({
      page,
    }) => {
      await openMaturity(page, [], { "/network/vpn/archive": archived })
      await page.goto("/network/vpn/wg0")
      await expect(identity(page, "wg0")).toContainText("2 of 5 online")
      await expect(page.getByRole("navigation", { name: "Tunnels" })).toBeHidden()
      await expectNetworkDetail(page, "tunnel", "VPN")
      await expect(page.getByRole("note", { name: "Office findings" })).toBeVisible()
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(0)
      // No view is its own scroller here: the page is.
      const scrollers = await page
        .getByRole("tabpanel")
        .evaluateAll((panels) => panels.filter((p) => p.scrollHeight > p.clientHeight + 1).length)
      expect(scrollers).toBe(0)
    })
  })
})

test.describe("a peer's page", () => {
  test("one peer owns the full width and keeps the history view", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openMaturity(page, [])
    await page.goto("/network/vpn/wg0/peers/1?tab=history")
    await expect(identity(page, "Ana's phone")).toBeVisible()
    await expect(page.getByRole("tab", { name: /^History/ })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await expectNetworkDetail(page, "peer", "wg0")
    // The way back is the tunnel's page.
    await page.locator("[data-slot=page-context]").getByRole("link", { name: "wg0" }).click()
    await expect(page).toHaveURL(/\/network\/vpn\/wg0$/)
  })

  test("is one pane on a phone, with no rail and nothing scrolled sideways", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openMaturity(page, [])
    await page.goto("/network/vpn/wg0/peers/4")
    await expect(identity(page, "Office")).toBeVisible()
    await expect(page.getByRole("navigation", { name: "Peers on wg0" })).toBeHidden()
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true)
    await expectNetworkDetail(page, "peer", "wg0")
  })

  test("removing a peer asks first, then goes back to its tunnel", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const mutations: Mutation[] = []
    await openMaturity(page, mutations)
    await page.goto("/network/vpn/wg0/peers/3")
    await identity(page, "Tablet").getByRole("button", { name: "More actions for Tablet" }).click()
    await page.getByRole("menuitem", { name: "Remove" }).click()
    await expect(page.getByText("Its key stops working now")).toBeVisible()
    await expect(page.getByRole("dialog")).toContainText(
      "To delete only the saved configuration, forget the saved copy.",
    )
    expect(mutations.filter((m) => m.method === "DELETE")).toEqual([])
    await page.getByRole("button", { name: "Remove", exact: true }).click()
    await expect
      .poll(() => mutations.find((m) => m.method === "DELETE")?.path)
      .toBe("/network/vpn/wireguard/wg0/peers/3")
    await expect(page).toHaveURL(/\/network\/vpn\/wg0$/)
  })

  test("a peer the tunnel does not have says so, with the way back", async ({ page }) => {
    await openMaturity(page, [])
    await page.goto("/network/vpn/wg0/peers/42")
    await expect(page.getByText("No such peer on wg0")).toBeVisible()
    await page.getByRole("link", { name: "Back to wg0" }).click()
    await expect(page).toHaveURL(/\/network\/vpn\/wg0$/)
  })
})

test("the list keeps every subject operable at twice the text size", async ({ page }) => {
  await openMaturity(page, [])
  await page.goto("/network/vpn/wg0")
  await doubleNetworkText(page)
  await expectNetworkSubjects(page)
})
