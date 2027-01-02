import { choosePageView, openPageViews } from "./page-views"
import { expectNetworkDetail } from "./network-detail"
import { expect, test, type Locator, type Page } from "@playwright/test"
import {
  admin,
  iso,
  json,
  links,
  loaded,
  mockNetwork,
  namespaces,
  type Mutation,
} from "./network-fixture"
import { risen } from "./risen"
import { expectTextFits } from "./text-fit"

/**
 * The Interfaces list and a device's own page, against the mocked API: what
 * the overhaul promises of them. The list opens on one line and its cards
 * are one height; a device is a place with an address, its views in that
 * address and a way back to its list. The address that used to open
 * the device's sheet lands on its page; every verb the sheet had still
 * writes what its route takes; and an account that may not change anything
 * is shown nothing it cannot use.
 */

const reader = { ...admin, capabilities: ["read"], user: { ...admin.user, role: "readonly" } }
const device = (page: Page) => page.locator("[data-slot=page]")
const identity = (page: Page, name: string) => page.getByRole("region", { name: `About ${name}` })
const saveBar = (page: Page) => page.getByRole("region", { name: "Save changes" })
const menu = (page: Page, name: string) => page.getByRole("button", { name: `More for ${name}` })

const downTunnel = {
  ...links.find((l) => l.name === "wg0"),
  name: "gre1",
  index: 43,
  kind: "gre",
  role: "tunnel",
  owner: "just-dashboard",
  managed: true,
  guard: undefined,
  adminUp: false,
  carrier: false,
  state: "down",
  remote: "198.51.100.7",
  local: "203.0.113.20",
  addresses: [],
}

const trail = {
  total: 5,
  entries: [
    {
      id: 5,
      ts: iso(4),
      username: "operator",
      action: "network.address.add",
      target: "jd-lab",
      detail: '{"cidr":"192.168.50.1/24"}',
      success: true,
    },
    {
      id: 4,
      ts: iso(50),
      username: "operator",
      action: "network.link.mtu",
      target: "jd-lab",
      detail: '{"mtu":9000}',
      success: false,
    },
    {
      id: 3,
      ts: iso(60 * 26),
      username: "operator",
      action: "network.link.create",
      target: "jd-lab",
      detail: '{"kind":"bridge"}',
      success: true,
    },
    {
      id: 2,
      ts: iso(60 * 30),
      username: "operator",
      action: "network.link.create",
      target: "vlan30",
      detail: '{"kind":"vlan"}',
      success: true,
    },
    {
      id: 1,
      ts: iso(60 * 40),
      username: "operator",
      action: "network.namespace.create",
      target: "jd-lab",
      detail: "",
      success: true,
    },
  ],
}

async function top(locator: Locator) {
  const box = await locator.boundingBox()
  if (!box) throw new Error("nothing to measure")
  return box.y
}

async function heights(locator: Locator) {
  return locator.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height))
}

/** Holds one read until `release` is called, so the page can be measured while it waits. */
async function hold(page: Page, path: string, body: unknown) {
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`**/api/v1${path}`, async (route) => {
    await gate
    await json(route, body)
  })
  return release
}

for (const width of [1280, 390]) {
  test.describe(`${width} wide`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 } })

    test("the list opens on one line of what is here, with no tile row", async ({ page }) => {
      await mockNetwork(page)
      await page.goto("/network/interfaces")
      await loaded(page)
      const line = page.getByRole("region", { name: "About the interfaces" })
      await expect(line).toContainText("9 devices")
      await expect(line).toContainText("uplink ens3")
      await expect(line).toContainText("2 made here")
      await expect(line).toContainText("All up")
      await expect(line.getByRole("button", { name: "New device", exact: true })).toBeVisible()
      await expect(page.locator('[data-slot="stat-grid"]')).toHaveCount(0)
      // The line is the first thing on the page.
      const first = page.locator("[data-slot=page] > :not(h1)").first()
      await expect(first).toHaveAttribute("data-slot", "host-identity")
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
    })

    test("the list's line stands in one place while the devices are read", async ({ page }) => {
      await mockNetwork(page)
      const release = await hold(page, "/network/links", links)
      await page.goto("/network/interfaces")
      const line = page.locator("[data-slot=host-identity]")
      await expect(line).toContainText("Reading")
      await risen(page)
      const waiting = await line.boundingBox()
      release()
      await expect(line).toContainText("9 devices")
      await risen(page)
      const landed = await line.boundingBox()
      expect(landed?.y).toBe(waiting?.y)
      expect(landed?.height).toBe(waiting?.height)
    })

    test("device and namespace cards are one height whatever they carry", async ({ page }) => {
      await mockNetwork(page, [], {
        overrides: {
          "/network/links": [...links, downTunnel],
          "/network/namespaces": [
            ...namespaces,
            { name: "empty", kind: "named", id: 3, managed: false, devices: [] },
            {
              name: "gone",
              kind: "container",
              managed: false,
              image: "busybox",
              pid: 99,
              devices: [],
              readError: "nsenter: cannot open /proc/99/ns/net: No such file or directory",
            },
          ],
        },
      })
      await page.goto("/network/interfaces")
      await loaded(page)
      await page.getByRole("button", { name: /Everything/ }).click()
      // With addresses and without, made here or not, up or down, a container's veth.
      const devices = page.locator("[data-slot=choice-list]:not([aria-label]) > li")
      await expect(devices.filter({ hasText: "gre1" })).toHaveCount(1)
      expect(new Set(await heights(devices)).size).toBe(1)

      await page.getByRole("switch", { name: "Show containers' namespaces" }).click()
      const cards = page.getByRole("list", { name: "Namespaces" }).locator("> li")
      await expect(cards).toHaveCount(5)
      // Removable, not removable, empty, unread: one height, and the count in one column.
      expect(new Set(await heights(cards)).size).toBe(1)
      const counts = cards.locator("[data-slot=namespace-members]")
      const rights = await counts.evaluateAll((nodes) =>
        nodes.map((node) => Math.round(node.getBoundingClientRect().right)),
      )
      expect(new Set(rights).size).toBe(1)
      await expect(cards.filter({ hasText: "lab" }).first()).toContainText("1 device")
      await expect(cards.filter({ hasText: "gone" })).toContainText("devices unknown")
      // A card does not grow to list its devices: they are its page's.
      await page.getByRole("link", { name: "Inspect lab", exact: true }).click()
      await expect(page).toHaveURL(/\/network\/interfaces\/namespaces\/named\/lab$/)
      await expect(page.locator("[data-slot=page]")).toContainText("lab-n")
      await expect(page.getByRole("dialog")).toHaveCount(0)
    })

    test("the address that opened the sheet lands on the device's page", async ({ page }) => {
      await mockNetwork(page)
      await page.goto("/network/interfaces?device=wg0")
      await expect(page).toHaveURL(/\/network\/interfaces\/wg0$/)
      await loaded(page)
      await expect(identity(page, "wg0")).toContainText("Tunnel")
      await expect(page.getByRole("dialog")).toHaveCount(0)
      await expect(page.locator('[data-slot="stat-grid"]')).toHaveCount(0)
      // The list is one press back.
      await page.getByRole("link", { name: "Interfaces", exact: true }).first().click()
      await expect(page).toHaveURL(/\/network\/interfaces$/)
    })

    test("device Settings keeps its draft and guards leaving from Traffic", async ({ page }) => {
      const mutations: Mutation[] = []
      await mockNetwork(page, mutations)
      await page.goto("/network/interfaces/vlan30?tab=settings")
      const mtu = device(page).getByRole("textbox", { name: "MTU", exact: true })
      await mtu.fill("1400")
      await expect(saveBar(page)).toContainText("1 unsaved change")
      await choosePageView(page, "Traffic")
      await expect(mtu).toBeHidden()
      await expect(saveBar(page)).toHaveCount(0)
      // A hidden form must not handle the window's Save shortcut.
      expect(
        await page.evaluate(() =>
          window.dispatchEvent(
            new KeyboardEvent("keydown", { ctrlKey: true, key: "s", cancelable: true }),
          ),
        ),
      ).toBe(true)
      const back = page.getByRole("link", { name: "Interfaces", exact: true }).first()
      await back.click()
      const leave = page.getByRole("dialog", { name: "Unsaved changes" })
      await expect(leave).toContainText("MTU")
      await leave.getByRole("button", { name: "Keep editing" }).click()
      await choosePageView(page, "Settings")
      await expect(mtu).toHaveValue("1400")
      await saveBar(page).getByRole("button", { name: "Discard" }).click()
      await back.click()
      await expect(page).toHaveURL(/\/network\/interfaces$/)
      expect(mutations).toEqual([])
    })

    test("a device's line stands in one place while the devices are read", async ({ page }) => {
      await mockNetwork(page)
      const release = await hold(page, "/network/links", links)
      await page.goto("/network/interfaces/ens3")
      const line = page.locator("[data-slot=device-identity]")
      await expect(line).toContainText("Reading")
      await risen(page)
      const waiting = await line.boundingBox()
      release()
      await expect(line).toContainText("Uplink")
      await risen(page)
      const landed = await line.boundingBox()
      expect(landed?.y).toBe(waiting?.y)
      expect(landed?.height).toBe(waiting?.height)
    })

    test("current traffic leads the page and the two ends have room for their values", async ({
      page,
    }) => {
      await mockNetwork(page)
      await page.goto("/network/interfaces/ens3")
      const chart = device(page).getByRole("heading", { name: "Last 15 minutes", level: 2 })
      await expect(chart).toBeInViewport({ ratio: 1 })
      const away = device(page).getByRole("region", { name: "Leads to" })
      const here = device(page).getByRole("region", { name: "On this server" })
      expect(await top(chart)).toBeLessThan(await top(away))
      expect(await top(chart)).toBeLessThan(await top(here))
      // Splitting each half into two more columns left the endpoint names
      // in the document but no space to paint them.
      for (const value of [away.getByText("The internet"), here.getByText(/203\.0\.113\.20\/32/)]) {
        await expect(value).toBeVisible()
        expect(
          await value.evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth),
        ).toBe(true)
      }
    })

    test("a device's views are in the address, and one it does not have opens on traffic", async ({
      page,
    }) => {
      await mockNetwork(page, [], { overrides: { "/audit/": trail } })
      await page.goto("/network/interfaces/jd-lab?tab=addresses")
      await loaded(page)
      // On a phone the view picker takes the screen and hides the device.
      await expect(device(page).getByRole("list", { name: "Addresses" })).toContainText(
        "192.168.50.1",
      )
      await openPageViews(page)
      await expect(page.getByRole("tab", { name: /Addresses/ })).toHaveAttribute(
        "aria-selected",
        "true",
      )
      for (const [name, tab] of [
        ["Ports", "ports"],
        ["Settings", "settings"],
        ["History", "history"],
      ]) {
        await choosePageView(page, new RegExp(name))
        await expect(page).toHaveURL(new RegExp(`/network/interfaces/jd-lab\\?tab=${tab}$`))
      }
      await choosePageView(page, "Traffic")
      await expect(page).toHaveURL(/\/network\/interfaces\/jd-lab$/)
      // A card has no ports: the address asks for a view it does not have.
      await page.goto("/network/interfaces/ens3?tab=ports")
      await loaded(page)
      await openPageViews(page)
      await expect(page.getByRole("tab", { name: "Ports" })).toHaveCount(0)
      await expect(page.getByRole("tab", { name: "Traffic" })).toHaveAttribute(
        "aria-selected",
        "true",
      )
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
    })

    test("address rows are one height, guarded or removable, and adding one moves none", async ({
      page,
    }) => {
      await mockNetwork(page, [], {
        overrides: {
          "/network/links": links.map((l) =>
            l.name === "jd-lab"
              ? {
                  ...l,
                  addresses: [
                    { cidr: "192.168.50.1/24", family: "inet", scope: "global", managed: true },
                    {
                      cidr: "2001:db8:50::1/64",
                      family: "inet6",
                      scope: "global",
                      managed: true,
                      guard: "Your browser is answered from this address.",
                    },
                    {
                      cidr: "fe80::42:aff:fe00:1/64",
                      family: "inet6",
                      scope: "link",
                      origin: "link-local",
                    },
                  ],
                }
              : l,
          ),
        },
      })
      await page.goto("/network/interfaces/jd-lab?tab=addresses")
      await loaded(page)
      const rows = device(page).locator("[data-slot=address-row]")
      await expect(rows).toHaveCount(3)
      expect(new Set(await heights(rows)).size).toBe(1)
      await expect(
        rows.nth(0).getByRole("button", { name: "Remove 192.168.50.1/24" }),
      ).toBeVisible()
      await expect(rows.nth(1)).toContainText("guarded")
      await expect(rows.nth(1).getByRole("button", { name: /^Remove/ })).toHaveCount(0)
      await expect(rows.nth(2).getByRole("button")).toHaveCount(0)
      const second = await top(rows.nth(1))
      await device(page).getByLabel("Address in CIDR form").fill("not an address")
      expect(await top(rows.nth(1))).toBe(second)
    })

    for (const tab of ["", "addresses", "ports", "settings", "history"]) {
      test(`the ${tab || "traffic"} view stays in one pane without scrolling sideways`, async ({
        page,
      }) => {
        await mockNetwork(page, [], { overrides: { "/audit/": trail } })
        await page.goto(`/network/interfaces/jd-lab${tab ? `?tab=${tab}` : ""}`)
        await loaded(page)
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          `${tab || "traffic"} at ${width}`,
        ).toBe(true)
      })
    }
  })
}

test.describe("device addresses on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 770 } })
  test("the first address fits beside the extra count and both rates", async ({ page }) => {
    await mockNetwork(page)
    await page.goto("/network/interfaces")
    await loaded(page)
    const row = page
      .locator("[data-slot=choice-row]")
      .filter({ has: page.getByRole("link", { name: "Open tailscale0", exact: true }) })
    const address = row.getByText("100.110.34.31", { exact: true })
    for (const large of [false, true]) {
      if (large) await page.addStyleTag({ content: "html { font-size: 200% !important }" })
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 770 })
        await row.evaluate((el) => el.scrollIntoView({ block: "center" }))
        await expectTextFits(address)
        for (const word of [/^↓ /, /^↑ /, /^\+1$/]) await expectTextFits(row.getByText(word))
      }
    }
    await address.tap()
    await expect(page).toHaveURL(/network\/interfaces\/tailscale0$/)
  })
})

test.describe("returning to Interfaces", () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test("the device keeps the full width and its selected view", async ({ page }) => {
    await mockNetwork(page)
    await page.goto("/network/interfaces/tailscale0?tab=addresses")
    await expect(identity(page, "tailscale0")).toBeVisible()
    await expect(page.getByRole("tab", { name: /^Addresses/ })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await expectNetworkDetail(page, "device", "Interfaces")
    await page.goto("/network/interfaces/jd-lab?tab=addresses")
    await expect(identity(page, "jd-lab")).toContainText("made here")
  })

  test("the list remembers its search and Everything, and a hidden device still opens directly", async ({
    page,
  }) => {
    await mockNetwork(page)
    await page.goto("/network/interfaces")
    await loaded(page)
    const search = page.getByLabel("Search devices", { exact: true })
    await search.fill("10.0")
    await page.getByRole("link", { name: "Open docker0", exact: true }).click()
    await expect(page).toHaveURL(/\/network\/interfaces\/docker0$/)
    const back = await expectNetworkDetail(page, "device", "Interfaces")
    await back.click()
    await expect(search).toHaveValue("10.0")
    await expect(page.getByRole("link", { name: "Open ens3", exact: true })).toHaveCount(0)
    await search.fill("")
    await expect(page.getByRole("link", { name: "Open ens3", exact: true })).toBeVisible()
    const loopback = page.getByRole("link", { name: "Open lo", exact: true })
    await expect(loopback).toHaveCount(0)
    await page.goto("/network/interfaces/veth6e4f828")
    await expect(identity(page, "veth6e4f828")).toBeVisible()
    await back.click()
    await page.getByRole("button", { name: /Everything/ }).click()
    await loopback.click()
    await expect(identity(page, "lo")).toBeVisible()
    await back.click()
    await expect(loopback).toBeVisible()
  })

  test("a long primary address leaves room for both rates and counts every extra address", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const address = "2001:0db8:0001:0002:0003:0004:0005:0006"
    await mockNetwork(page, [], {
      overrides: {
        "/network/links": links.map((link) =>
          link.name === "ens3"
            ? {
                ...link,
                addresses: [
                  { cidr: address + "/64", family: "inet6", scope: "global" },
                  { cidr: "192.0.2.1/32", family: "inet", scope: "global" },
                  { cidr: "fe80::1/64", family: "inet6", scope: "link" },
                ],
              }
            : link,
        ),
      },
    })
    await page.goto("/network/interfaces")
    await loaded(page)
    const row = page
      .locator('[data-slot="choice-row"]')
      .filter({ has: page.getByRole("link", { name: "Open ens3", exact: true }) })
    await expect(row).toContainText(address)
    await expect(row).not.toContainText("192.0.2.1")
    await expect(row).not.toContainText("this system's network configuration")
    for (const word of [/^↓ /, /^↑ /, /^\+2$/]) {
      await expect(row.getByText(word)).toBeInViewport({ ratio: 1 })
    }
    const large = await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    await row.evaluate((el) => el.scrollIntoView({ block: "center" }))
    await expectTextFits(row.getByText(address))
    await large.evaluate((el) => el.parentNode?.removeChild(el))
    await row.getByRole("link", { name: "Open ens3", exact: true }).click()
    await loaded(page)
    const header = identity(page, "ens3")
    await expect(header).toContainText("Guarded")
    await expect(header).not.toContainText(/\+\d|and \d more/)
    const here = device(page).getByRole("region", { name: "On this server" })
    await expect(here.getByText("3 addresses", { exact: true })).toHaveCount(1)
    await here.getByRole("button", { name: "ens3’s addresses" }).click()
    await expect(page).toHaveURL(/\/network\/interfaces\/ens3\?tab=addresses$/)
    const rows = device(page).locator('[data-slot="address-row"]')
    await expect(rows).toHaveCount(3)
    await expect(rows.first()).toContainText(address)
    await expect(rows.last()).toContainText("fe80::1/64")
    expect(await rows.first().evaluate((row) => row.scrollWidth <= row.clientWidth)).toBe(true)
  })

  test("a phone shows the namespace device and resolver before the empty listeners", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockNetwork(page)
    await page.goto("/network/interfaces/namespaces/named/lab")
    const devices = page.getByRole("list", { name: "Devices inside it" })
    await expect(devices).toContainText("192.168.50.20/24")
    await expect(devices).toContainText("MTU 1500")
    const resolver = page.getByText("192.168.50.1", { exact: true })
    const empty = page.getByText("Nothing listens inside it.", { exact: true })
    await expect(empty).toBeInViewport()
    expect(await top(devices)).toBeLessThan(await top(resolver))
    expect(await top(resolver)).toBeLessThan(await top(empty))
  })

  test("a phone offers the way back without switching devices", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockNetwork(page)
    await page.goto("/network/interfaces/ens3")
    await expect(identity(page, "ens3")).toContainText("Uplink")
    await expectNetworkDetail(page, "device", "Interfaces")
  })
})

test.describe("the interface chart legend", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 720 } })

  test("fits a small phone and keeps its latest reading at larger text", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    const now = Math.floor(Date.now() / 1000)
    const ens3 = [
      { t: now - 4, rx: 300 * 1024, tx: 100 * 1024 },
      { t: now - 2, rx: 900 * 1024, tx: 700 * 1024 },
      { t: now, rx: 480 * 1024, tx: 340 * 1024 },
    ]
    await mockNetwork(page, [], {
      overrides: { "/network/traffic/live": { now, series: { ens3 } } },
    })
    await page.goto("/network/interfaces/ens3")
    const plot = device(page).locator("[data-slot=metric-chart]")
    const legend = device(page).locator("[data-slot=series-legend]")
    const headings = legend.getByRole("columnheader")
    const incoming = legend.getByRole("row", { name: /^In\b/ }).getByRole("cell")
    const outgoing = legend.getByRole("row", { name: /^Out\b/ }).getByRole("cell")
    await expect(headings).toHaveText(["Series", "Min", "Mean", "Max", "Now"])
    await expect(incoming).toHaveText([
      "In",
      "300.0 KB/s",
      "560.0 KB/s",
      "900.0 KB/s",
      "480.0 KB/s",
    ])
    await expect(outgoing).toHaveText([
      "Out",
      "100.0 KB/s",
      "380.0 KB/s",
      "700.0 KB/s",
      "340.0 KB/s",
    ])
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await risen(page)

    const fits = () => legend.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)
    const latestInView = () =>
      legend.evaluate((node) => {
        const frame = node.getBoundingClientRect()
        return [...node.querySelectorAll("tr > :last-child")].every((cell) => {
          const box = cell.getBoundingClientRect()
          return box.right <= frame.right + 1 && box.left >= frame.left - 1
        })
      })
    for (const width of [360, 320]) {
      await page.setViewportSize({ width, height: 720 })
      await expect.poll(fits).toBe(true)
      await expect(legend).not.toHaveAttribute("tabindex", "0")
      expect(await latestInView()).toBe(true)
    }

    const height = (await legend.boundingBox())!.height
    await plot.press("Home")
    await expect(headings.last()).toHaveText("At cursor")
    await expect(incoming.last()).toHaveText("300.0 KB/s")
    await plot.press("ArrowRight")
    await expect(incoming.last()).toHaveText("900.0 KB/s")
    expect(await fits()).toBe(true)
    expect((await legend.boundingBox())!.height).toBe(height)
    await plot.press("Escape")
    await expect(headings.last()).toHaveText("Now")
    await expect(incoming.last()).toHaveText("480.0 KB/s")

    // With larger text the history can need a sideways scroll. The latest
    // column must be readable both before and during that scroll.
    const larger = await page.addStyleTag({ content: "html { font-size: 150% !important }" })
    await expect(legend).toHaveAttribute("tabindex", "0")
    expect(await latestInView()).toBe(true)
    await legend.press("ArrowRight")
    await expect.poll(() => legend.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0)
    expect(await latestInView()).toBe(true)
    await expect(headings.last()).toHaveText("Now")
    await larger.evaluate((style) => {
      style.parentNode?.removeChild(style)
    })
    await expect.poll(fits).toBe(true)
    await expect(legend).not.toHaveAttribute("tabindex", "0")
  })
})

test.describe("a device's page", () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test("draws what the device is wired to, each end opening what it is", async ({ page }) => {
    await mockNetwork(page)
    await page.goto("/network/interfaces/ens3")
    await loaded(page)
    const away = device(page).getByRole("region", { name: "Leads to" })
    await expect(away).toContainText("The internet")
    const here = device(page).getByRole("region", { name: "On this server" })
    await expect(here.getByRole("link", { name: "Open vlan30" })).toHaveAttribute(
      "href",
      "/network/interfaces/vlan30",
    )
    // Where it answers opens its addresses.
    await here.getByRole("button", { name: "ens3’s addresses" }).click()
    await expect(page).toHaveURL(/\/network\/interfaces\/ens3\?tab=addresses$/)

    await page.goto("/network/interfaces/jd-lab")
    await loaded(page)
    await expect(
      device(page).getByRole("region", { name: "Leads to" }).getByRole("link", {
        name: "Open vlan30",
      }),
    ).toBeVisible()
  })

  test("a page left on a view and handed its bare address opens on Traffic, without a reload", async ({
    page,
  }) => {
    await mockNetwork(page)
    await page.goto("/network/interfaces/jd-lab?tab=ports")
    await loaded(page)
    const tab = (name: string) => page.getByRole("tab", { name: new RegExp(`^${name}`) })
    await expect(tab("Ports")).toHaveAttribute("aria-selected", "true")
    // A mark on the document, which a reload would wipe.
    await page.evaluate(() => Object.assign(window, { stayed: true }))
    // A client navigation that takes the view out, as a link to the bare page does.
    await page.evaluate(() => window.history.pushState(null, "", window.location.pathname))
    await expect(page).toHaveURL(/\/network\/interfaces\/jd-lab$/)
    await expect(tab("Traffic")).toHaveAttribute("aria-selected", "true")
    await expect(tab("Ports")).toHaveAttribute("aria-selected", "false")
    expect(await page.evaluate(() => "stayed" in window)).toBe(true)
    // Back hands it the view again, which is followed too.
    await page.goBack()
    await expect(page).toHaveURL(/\/network\/interfaces\/jd-lab\?tab=ports$/)
    await expect(tab("Ports")).toHaveAttribute("aria-selected", "true")
    expect(await page.evaluate(() => "stayed" in window)).toBe(true)
  })

  test("says what it has carried since it was made, in words", async ({ page }) => {
    await mockNetwork(page)
    await page.goto("/network/interfaces/ens3")
    await loaded(page)
    // The endpoints above these counters also use reading lines.
    const since = device(page).locator(
      "[data-slot=reading-lines][aria-label='Since it was created']",
    )
    await expect(since.locator("[data-slot=reading-line]")).toHaveCount(3)
    await expect(since).toContainText("Received")
    await expect(since).toContainText("packets")
    await expect(since).toContainText("Faults")
  })

  test("an incomplete Docker join stays above the device's traffic", async ({ page }) => {
    const name = "veth6e4f828"
    const reason = "The Docker endpoint could not be matched."
    await mockNetwork(page, [], {
      overrides: {
        "/network/links": links.map((link) =>
          link.name === name
            ? { ...link, dockerJoin: "unresolved", dockerJoinReason: reason }
            : link,
        ),
      },
    })
    await page.goto(`/network/interfaces/${name}`)
    const warning = device(page).getByText(reason)
    await expect(warning).toBeVisible()
    expect(await top(warning)).toBeLessThan(
      await top(device(page).getByRole("heading", { name: "Last 15 minutes" })),
    )
  })

  test("sets a device that is down up from its line, and one that is up down from its menu", async ({
    page,
  }) => {
    const mutations: Mutation[] = []
    await mockNetwork(page, mutations, { overrides: { "/network/links": [...links, downTunnel] } })
    await page.goto("/network/interfaces/gre1")
    await loaded(page)
    await expect(identity(page, "gre1")).toContainText("Down")
    await identity(page, "gre1").getByRole("button", { name: "Set up", exact: true }).click()
    await expect
      .poll(() => mutations)
      .toEqual([{ method: "POST", path: "/network/links/gre1/up", body: null }])

    await page.goto("/network/interfaces/jd-lab")
    await loaded(page)
    // A device that is up has no command on its line: setting it down is in the menu.
    await expect(identity(page, "jd-lab").getByRole("button", { name: "Set up" })).toHaveCount(0)
    await menu(page, "jd-lab").click()
    await page.getByRole("menuitem", { name: "Set down" }).click()
    const confirm = page.getByRole("dialog", { name: "Set jd-lab down" })
    await confirm.getByRole("button", { name: "Set down", exact: true }).click()
    await expect
      .poll(() => mutations.at(-1))
      .toEqual({ method: "POST", path: "/network/links/jd-lab/down", body: null })
    await expect(confirm).toHaveCount(0)
  })

  test("deletes a device the dashboard made and goes back to the list", async ({ page }) => {
    const mutations: Mutation[] = []
    await mockNetwork(page, mutations)
    await page.goto("/network/interfaces/jd-lab")
    await loaded(page)
    await menu(page, "jd-lab").click()
    await page.getByRole("menuitem", { name: "Delete" }).click()
    await page
      .getByRole("dialog", { name: "Delete jd-lab" })
      .getByRole("button", { name: "Delete", exact: true })
      .click()
    await expect
      .poll(() => mutations)
      .toEqual([{ method: "DELETE", path: "/network/links/jd-lab", body: null }])
    await expect(page).toHaveURL(/\/network\/interfaces$/)
    // The uplink was not made here: it has nothing to delete.
    await page.goto("/network/interfaces/ens3")
    await loaded(page)
    await menu(page, "ens3").click()
    await expect(page.getByRole("menuitem", { name: "Delete" })).toHaveCount(0)
  })

  test("adds and removes a static address", async ({ page }) => {
    const mutations: Mutation[] = []
    await mockNetwork(page, mutations)
    await page.goto("/network/interfaces/jd-lab?tab=addresses")
    await loaded(page)
    await device(page).getByLabel("Address in CIDR form").fill("192.168.50.2/24")
    await device(page).getByRole("button", { name: "Add", exact: true }).click()
    await expect
      .poll(() => mutations)
      .toEqual([
        {
          method: "POST",
          path: "/network/links/jd-lab/addresses",
          body: { cidr: "192.168.50.2/24" },
        },
      ])
    await expect(device(page).getByLabel("Address in CIDR form")).toHaveValue("")
    await device(page).getByRole("button", { name: "Remove 192.168.50.1/24" }).click()
    await page
      .getByRole("dialog", { name: "Remove 192.168.50.1/24" })
      .getByRole("button", { name: "Remove", exact: true })
      .click()
    await expect
      .poll(() => mutations.at(-1))
      .toMatchObject({ method: "DELETE", path: "/network/links/jd-lab/addresses" })
  })

  test("saves the MTU and a bridge move through the page's one Save, the move confirmed", async ({
    page,
  }) => {
    const mutations: Mutation[] = []
    await mockNetwork(page, mutations)
    await page.goto("/network/interfaces/vlan30?tab=settings")
    await loaded(page)
    await expect(saveBar(page)).toHaveCount(0)
    const mtu = device(page).getByRole("textbox", { name: "MTU", exact: true })
    await mtu.fill("14x")
    await expect(device(page).getByText("A whole number of bytes.")).toBeVisible()
    await expect(saveBar(page).getByRole("button", { name: /^Save/ })).toBeDisabled()
    await mtu.fill("1400")
    await device(page).getByRole("combobox", { name: "Bridge membership" }).click()
    await page.getByRole("option", { name: "No bridge" }).click()
    await expect(saveBar(page)).toContainText("2 unsaved changes")
    await expect(saveBar(page)).toContainText("Applies immediately")
    await saveBar(page).getByRole("button", { name: /^Save/ }).click()
    const confirm = page.getByRole("dialog", { name: "Remove vlan30 from its bridge" })
    await confirm.getByRole("button", { name: "Apply", exact: true }).click()
    await expect
      .poll(() => mutations)
      .toEqual([
        { method: "POST", path: "/network/links/vlan30/mtu", body: { mtu: 1400 } },
        { method: "POST", path: "/network/links/vlan30/master", body: { master: "" } },
      ])
  })

  test("a bridge move that is not confirmed is not written and stays to be saved", async ({
    page,
  }) => {
    const mutations: Mutation[] = []
    await mockNetwork(page, mutations)
    await page.goto("/network/interfaces/vlan30?tab=settings")
    await loaded(page)
    await device(page).getByRole("combobox", { name: "Bridge membership" }).click()
    await page.getByRole("option", { name: "No bridge" }).click()
    await saveBar(page).getByRole("button", { name: /^Save/ }).click()
    await page
      .getByRole("dialog", { name: "Remove vlan30 from its bridge" })
      .getByRole("button", { name: "Cancel" })
      .click()
    await expect(saveBar(page)).toContainText("1 unsaved change")
    await expect(saveBar(page).getByRole("button", { name: /^Save/ })).toBeFocused()
    expect(mutations).toEqual([])
    await saveBar(page).getByRole("button", { name: "Discard" }).click()
    await expect(saveBar(page)).toHaveCount(0)
    await expect(device(page).getByRole("combobox", { name: "Bridge membership" })).toContainText(
      "jd-lab",
    )
  })

  test("reads what was done to this device, and says when the server refused", async ({ page }) => {
    await mockNetwork(page, [], { overrides: { "/audit/": trail } })
    await page.goto("/network/interfaces/jd-lab?tab=history")
    await loaded(page)
    const rows = device(page).locator("[data-slot=history-row]")
    // Its own three: not vlan30's, and not the namespace that shares its name.
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText("Address added")
    await expect(rows.nth(0)).toContainText("192.168.50.1/24")
    await expect(rows.nth(1)).toContainText("MTU changed (refused)")
    await expect(rows.nth(2)).toContainText("Made")
    await risen(page)
    expect(new Set(await heights(rows)).size).toBe(1)
    await expect(page.getByRole("tab", { name: /History/ })).toContainText("3")
  })

  test("a device nobody changed says so, with the way to the whole trail", async ({ page }) => {
    await mockNetwork(page, [], { overrides: { "/audit/": { entries: [], total: 0 } } })
    await page.goto("/network/interfaces/ens3?tab=history")
    await loaded(page)
    await expect(device(page).getByText("Nothing was changed from the dashboard")).toBeVisible()
    await expect(device(page).getByRole("link", { name: "Open the audit log" })).toHaveAttribute(
      "href",
      "/audit",
    )
  })

  test("a name no device answers to says so, with the way back", async ({ page }) => {
    await mockNetwork(page)
    await page.goto("/network/interfaces/nope0")
    await loaded(page)
    await expect(page.getByText("No device named nope0")).toBeVisible()
    await expect(page.getByRole("link", { name: "Back to the interfaces" })).toHaveAttribute(
      "href",
      "/network/interfaces",
    )
    await expect(page.getByRole("tablist")).toHaveCount(0)
  })

  test("a failed first read is an error with a retry, not an empty device", async ({ page }) => {
    await mockNetwork(page)
    let fail = true
    await page.route("**/api/v1/network/links", (route) =>
      fail
        ? json(
            route,
            { error: { code: "unavailable", message: "ip link did not answer", retryable: true } },
            503,
          )
        : json(route, links),
    )
    await page.goto("/network/interfaces/ens3")
    const body = page.getByText("ip link did not answer")
    await expect(body).toBeVisible()
    await expect(page.getByText("No device named ens3")).toHaveCount(0)
    fail = false
    await page.getByRole("button", { name: "Try again" }).last().click()
    await expect(identity(page, "ens3")).toContainText("Uplink")
  })
})

test.describe("an account that may only read", () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test("sees the list with nothing it cannot use", async ({ page }) => {
    await mockNetwork(page, [], { session: reader })
    await page.goto("/network/interfaces")
    await loaded(page)
    await expect(page.getByRole("region", { name: "About the interfaces" })).toContainText(
      "9 devices",
    )
    await expect(page.getByRole("button", { name: "New device" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "New namespace" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "More for lab" })).toHaveCount(0)
    // It can still open a device and a namespace.
    await expect(page.getByRole("link", { name: "Open ens3", exact: true })).toBeVisible()
    await expect(page.getByRole("link", { name: "Inspect lab", exact: true })).toBeVisible()
  })

  test("sees a device with no command, no field and no history, and asks for none of it", async ({
    page,
  }) => {
    const asked: string[] = []
    await mockNetwork(page, [], {
      session: reader,
      overrides: { "/network/links": [...links, downTunnel] },
    })
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname
      if (path.includes("/audit") || path.includes("/native/profiles/")) asked.push(path)
    })
    await page.goto("/network/interfaces/jd-lab")
    await loaded(page)
    await expect(identity(page, "jd-lab")).toContainText("Up")
    await expect(menu(page, "jd-lab")).toHaveCount(0)
    await expect(page.getByRole("tab", { name: /History/ })).toHaveCount(0)

    await page.getByRole("tab", { name: /Addresses/ }).click()
    await expect(device(page).getByRole("list", { name: "Addresses" })).toContainText(
      "192.168.50.1",
    )
    await expect(device(page).getByLabel("Address in CIDR form")).toHaveCount(0)
    await expect(device(page).getByRole("button", { name: /^Remove/ })).toHaveCount(0)

    await page.getByRole("tab", { name: "Settings" }).click()
    await expect(device(page).getByRole("heading", { name: "Device", exact: true })).toBeVisible()
    await expect(device(page).getByText("jd-lab's own VLANs")).toBeVisible()
    const pane = page.getByRole("tabpanel")
    await expect(pane.getByRole("textbox")).toHaveCount(0)
    await expect(pane.getByRole("combobox")).toHaveCount(0)
    await expect(pane.locator("button:disabled, input:disabled")).toHaveCount(0)

    // A device that is down offers it no Set up.
    await page.goto("/network/interfaces/gre1")
    await loaded(page)
    await expect(identity(page, "gre1")).toContainText("Down")
    await expect(page.getByRole("button", { name: "Set up" })).toHaveCount(0)
    expect(asked).toEqual([])
  })
})

test("exceptional device states precede rates and retain a full IPv6 address on phones", async ({
  page,
}) => {
  const address = "2001:db8:aaaa:bbbb:cccc:dddd:eeee:ffff"
  const physical = {
    ...links[0],
    name: "ens4",
    role: "physical",
    state: "unknown",
    carrier: false,
    adminUp: true,
  }
  await mockNetwork(page, [], {
    overrides: {
      "/network/links": [
        { ...downTunnel, addresses: [{ family: "inet6", scope: "global", cidr: address + "/64" }] },
        physical,
        { ...physical, name: "ens5", state: "down" },
      ],
    },
  })
  await page.goto("/network/interfaces")
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    for (const [name, state] of [
      ["gre1", "Down"],
      ["ens4", "Unknown"],
      ["ens5", "No carrier"],
    ]) {
      const row = page.locator("[data-slot=choice-row]").filter({ hasText: name })
      await expectTextFits(row.getByText(state, { exact: true }).filter({ visible: true }))
    }
    await expectTextFits(page.getByText(address, { exact: false }).first())
  }
})

test("the phone device picker exposes the name and keeps the draft when the kind changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 680 })
  const mutations: Mutation[] = []
  await mockNetwork(page, mutations)
  await page.goto("/network/interfaces")
  await page.getByRole("button", { name: "New device" }).click()
  const dialog = page.getByRole("dialog")
  const name = dialog.getByLabel("Name", { exact: true })
  await expect(name).toBeInViewport({ ratio: 1 })
  await name.fill("jd-lab-test")
  const kind = dialog.getByRole("combobox", { name: "Device type" })
  await kind.click()
  await page.getByRole("option", { name: "VXLAN", exact: true }).click()
  await expect(name).toHaveValue("jd-lab-test")
  await expect(dialog.getByLabel("VNI", { exact: true })).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Create jd-lab-test" })).toBeDisabled()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  expect(mutations).toEqual([])
})
