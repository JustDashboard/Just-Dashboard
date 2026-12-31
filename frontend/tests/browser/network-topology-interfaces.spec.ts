import { choosePageView } from "./page-views"
import { expectPhoneScreen } from "./phone-screen"
import { expectNetworkDetail } from "./network-detail"
import { doubleNetworkText } from "./network-reflow"
import { expectTextFits } from "./text-fit"
import { expect, test, type Page } from "@playwright/test"
import {
  firewall,
  iso,
  json,
  links,
  loaded,
  mockNetwork,
  namespaces,
  namespaceDetail,
  overview,
  type Mutation,
} from "./network-fixture"

/**
 * The Overview's identity, flow paths, throughput age and incident history,
 * and a device's page: its driver, bridge, readiness and namespace readings,
 * against the mocked API. Each check is about what a page does with an
 * answer — a failed reading drawn as failed, a selection drilled into the
 * devices under it, a membership change previewed before it is offered.
 */

test.use({ viewport: { width: 1440, height: 1000 } })

const now = () => Math.floor(Date.now() / 1000)

/**
 * Opens a device by the address that used to open its sheet, which the
 * Overview and the Drift page still send: it lands on the device's own page.
 */
async function openDevice(page: Page, name: string, tab?: string) {
  await page.goto(`/network/interfaces?device=${encodeURIComponent(name)}`)
  await expect(page).toHaveURL(new RegExp(`/network/interfaces/${name}$`))
  await loaded(page)
  if (tab) await choosePageView(page, tab)
  return page.locator("[data-slot=page]")
}

/** The page's one Save, which floats while a section holds an edit. */
const saveBar = (page: Page) => page.getByRole("region", { name: "Save changes" })

test("the identity says both forwarding families and keeps a translated source from posing as public", async ({
  page,
}) => {
  await mockNetwork(page, [], {
    overrides: {
      "/network/overview": {
        ...overview,
        forwarding: { ipv4: true, ipv6: false },
        identity: [
          {
            ...overview.identity[0],
            source: "10.0.0.5",
            sourceScope: "private",
            public: "translated",
            detail:
              "Traffic leaves from 10.0.0.5, which is not routable on the internet, so a router or the provider translates it. The public address it becomes was not observed by this host.",
          },
          { ...overview.identity[1], forwarding: false },
        ],
      },
    },
  })
  await page.goto("/network")
  await loaded(page)
  await expect(page.getByTestId("forwarding-families")).toHaveText(
    "IPv4 routing · IPv6 not routing",
  )
  await expect(
    page
      .locator("[data-slot=host-identity]")
      .getByText("translated upstream; public address not observed"),
  ).toBeVisible()
  // Each way out is a line: a sentence, what it establishes, and the
  // explanation behind the note.
  const ways = page.getByRole("list", { name: "Ways out" })
  const v4 = ways.locator("li[data-family=inet]")
  await expect(v4).toContainText("Leaves ens3 via 203.0.113.1 from 10.0.0.5, private")
  await expect(v4).toContainText("translated upstream; public address not observed")
  await v4.getByRole("button", { name: "About the IPv4 way out" }).focus()
  await expect(page.getByRole("tooltip")).toContainText("was not observed by this host")
  await page.keyboard.press("Escape")
  const v6 = ways.locator("li[data-family=inet6]")
  await expect(v6).toContainText("NIC address is public")
  await expect(v6).toContainText("forwarding off")
  await expect(page.getByRole("table").filter({ hasText: "The internet sees" })).toHaveCount(0)
})

test("Paths in use counts flows and the phone topology keeps both rates", async ({ page }) => {
  await mockNetwork(page)
  await page.goto("/network")
  await loaded(page)
  const paths = page.getByRole("list", { name: "Paths in use" })
  await expect(paths.getByText("31 flows")).toBeVisible()
  await expect(paths.getByText("masqueraded")).toBeVisible()
  await expect(
    paths.getByText("web → br-93e5e9c9442b → this server → masquerade on ens3 → the internet"),
  ).toBeVisible()
  await expect(page.getByText("57 tracked flows")).toBeVisible()
  await expect(paths.getByRole("link", { name: "The internet" }).first()).toHaveAttribute(
    "href",
    "/network/interfaces/ens3",
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByText("57 tracked flows")).toBeVisible()
  const identity = page.getByRole("region", { name: "About the network" })
  await expect(identity).toContainText("203.0.113.20")
  await expect(identity).toContainText("1 Gb/s")
  const topology = page.getByTestId("topology")
  await expect(topology).not.toContainText("tracked flow")
  const uplink = topology.getByRole("link", { name: "Uplink · ens3 The internet" })
  const rates = uplink.getByText(/↓ .*B\/s ↑ .*B\/s/)
  await expect(rates).toBeVisible()
  expect(
    await rates.evaluate((el) => el.parentElement!.scrollWidth <= el.parentElement!.clientWidth),
  ).toBe(true)
  await doubleNetworkText(page)
  for (const count of ["4 of 7 online", "2 of 4 peers online"]) {
    const row = topology.getByRole("link").filter({ hasText: count })
    await expectTextFits(row.getByText(count, { exact: true }), { scroll: true })
    await expectTextFits(row.getByText(/↓ .*B\/s ↑ .*B\/s/), { scroll: true })
    expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  }
})

test("an IPv6 uplink keeps both rates while a down tunnel reports its state", async ({ page }) => {
  const address = "2001:0db8:aafe:998f:1203:abcd:12fa:9876"
  const devices = links.map((link) =>
    link.name === "wg0" ? { ...link, adminUp: false, state: "down" } : link,
  )
  await page.setViewportSize({ width: 320, height: 700 })
  await mockNetwork(page, [], {
    overrides: {
      "/network/overview": { ...overview, publicAddresses: [`${address}/64`], links: devices },
      "/network/links": devices,
    },
  })
  await page.goto("/network")
  await loaded(page)
  const topology = page.getByTestId("topology")
  const uplink = topology.getByRole("link", { name: "Uplink · ens3 The internet" })
  const tunnel = topology.getByRole("link", { name: "WireGuard wg0" })
  for (const enlarged of [false, true]) {
    if (enlarged) await doubleNetworkText(page)
    for (const text of [
      uplink.getByText(address, { exact: true }),
      uplink.getByText(/↓ .*B\/s ↑ .*B\/s/),
      tunnel.getByText("down", { exact: true }),
    ]) {
      await expectTextFits(text, { scroll: true })
    }
    await expect(tunnel).not.toContainText("B/s")
    for (const row of [uplink, tunnel]) {
      expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    }
  }
})

test("a failed connection-tracking read is said, not drawn as no traffic", async ({ page }) => {
  await mockNetwork(page, [], {
    overrides: {
      "/network/overview": {
        ...overview,
        flows: {
          state: "failed",
          error: "reading connection tracking needs CAP_NET_ADMIN in the host's network namespace",
          readAt: iso(0),
          total: 0,
          classified: 0,
          truncated: false,
          accounting: false,
          edges: [],
        },
      },
    },
  })
  await page.goto("/network")
  await loaded(page)
  await expect(page.getByText("Connection tracking could not be read")).toBeVisible()
  await expect(
    page.getByText("The topology still shows each device’s traffic rates."),
  ).toBeVisible()
  await expect(page.getByText("CAP_NET_ADMIN", { exact: false })).toBeVisible()
  await expect(page.getByText("No tracked flow crosses")).toHaveCount(0)
})

test("throughput says how old its newest reading is and turns stale when the ring stops", async ({
  page,
}) => {
  await mockNetwork(page)
  await page.goto("/network")
  await loaded(page)
  await expect(page.getByTestId("observation-age")).toHaveText(/observed \d+ s ago/)

  const stale = now() - 120
  await mockNetwork(page, [], {
    overrides: {
      "/network/traffic/live": {
        now: stale,
        series: {
          ens3: [
            { t: stale - 2, rx: 10, tx: 20 },
            { t: stale, rx: 10, tx: 20 },
          ],
        },
      },
    },
  })
  await page.goto("/network")
  await loaded(page)
  await expect(page.getByText(/Last reading 2 min ago/)).toBeVisible()
})

test("a failed live poll keeps the ring with a dated retry", async ({ page }) => {
  await mockNetwork(page)
  let reads = 0
  await page.route("**/api/v1/network/traffic/live*", async (route) => {
    reads++
    if (reads === 1) {
      const t = now()
      return json(route, {
        now: t,
        series: {
          ens3: [
            { t: t - 2, rx: 100, tx: 50 },
            { t, rx: 120, tx: 60 },
          ],
        },
      })
    }
    return json(route, { error: { code: "busy", message: "The sampler did not answer" } }, 503)
  })
  await page.goto("/network")
  await loaded(page)
  const warning = page
    .getByRole("alert")
    .filter({ hasText: "Showing the last known live throughput" })
  await expect(warning).toBeVisible()
  await expect(warning.getByText("The sampler did not answer")).toBeVisible()
  await expect(warning.locator("time")).toHaveAttribute("datetime", /T/)
  await expect(warning.getByRole("button", { name: "Refresh" })).toBeVisible()
})

test("the throughput lines and the chart drill into the devices under them", async ({ page }) => {
  await mockNetwork(page)
  await page.goto("/network")
  await loaded(page)
  const chart = page.locator("[data-slot=panel]").filter({ hasText: "Last 15 minutes" }).first()
  await expect(chart.getByRole("link", { name: "wg0" })).toHaveAttribute(
    "href",
    "/network/interfaces/wg0",
  )
  const plot = chart.locator("[data-slot=metric-plot]").first()
  await plot.scrollIntoViewIfNeeded()
  const box = await plot.boundingBox()
  if (!box) throw new Error("the chart has no box")
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 8 })
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 8 })
  await page.mouse.up()
  const carried = page.getByLabel("What carried the selection")
  await expect(carried.getByText(/Carried between/)).toBeVisible()
  await expect(carried.getByRole("link", { name: "ens3" })).toBeVisible()
  await carried.getByRole("button", { name: "Clear" }).click()
  await expect(carried).toHaveCount(0)

  await page.getByRole("link", { name: /^In .*received from the internet · ens3/ }).click()
  await expect(page).toHaveURL(/\/network\/interfaces\/ens3$/)
  await expect(page.getByRole("region", { name: "About ens3" })).toContainText("Uplink")
})

// What a keyboard and a screen reader need of the overview. A node's mark is
// a link, and a device's name is drawn in mono rather than passed as words, so
// the link around its mark had no name at all. And a table that scrolls with
// nothing in it to focus is itself a stop, or the rows past its fold could not
// be reached; one that does not scroll adds no stop.
test("a topology line names what it opens, and a scrolling table of plain rows can be reached", async ({
  page,
}) => {
  await mockNetwork(page)
  await page.goto("/network")
  await loaded(page)
  const lines = page.getByTestId("topology").getByRole("link")
  await expect(lines.first()).toBeVisible()
  const names = await lines.evaluateAll((nodes) =>
    nodes.map((node) => (node.getAttribute("aria-label") ?? node.textContent ?? "").trim()),
  )
  expect(names.filter((name) => name === "")).toEqual([])
  // The private bridge is the one the audit met with no name.
  expect(names.some((name) => name.includes("jd-lab"))).toBe(true)

  // The overview has no table left; the firewall's policy by family is one
  // of plain rows.
  await mockNetwork(page, [], {
    overrides: {
      "/firewall/": {
        ...firewall,
        effective: {
          families: [
            { family: "ipv4", filtered: true, incoming: "deny", outgoing: "allow", routed: "deny" },
            { family: "ipv6", filtered: true, incoming: "deny", outgoing: "allow", routed: "deny" },
          ],
          interfaces: [],
        },
      },
    },
  })
  await page.goto("/network/firewall")
  await loaded(page)
  const table = page.locator("[data-slot=table-container]").filter({ hasText: "Filtered" })
  await expect(table).toHaveCount(1)
  await expect(table).not.toHaveAttribute("tabindex")
  // The same table in a box shorter than its rows.
  await table.evaluate((node) => {
    ;(node as HTMLElement).style.maxHeight = "60px"
  })
  await expect(table).toHaveAttribute("tabindex", "0")
  await expect(table).toHaveAttribute("role", "region")
  await expect(table).toHaveAttribute("aria-label", /.+/)
  await table.focus()
  expect(
    await table.evaluate((node) => document.activeElement === node && node.scrollHeight > 60),
  ).toBe(true)
})

test("a failed native reading remains an error without advisory findings or incidents", async ({
  page,
}) => {
  await mockNetwork(page, [], {
    overrides: {
      "/network/overview": {
        ...overview,
        firewall: { available: false, enabled: false, rules: 0 },
        observations: [
          {
            source: "firewall",
            label: "The host firewall",
            state: "failed",
            error: "ufw status timed out",
            href: "/network/firewall",
          },
        ],
      },
    },
  })
  await page.goto("/network")
  await loaded(page)
  await expect(page.getByRole("alert").filter({ hasText: "ufw status timed out" })).toBeVisible()
  await expect(
    page.getByTestId("topology").locator("a[href='/network/firewall'][data-slot=reading-line]"),
  ).toContainText("Not read")
  await expect(page.getByText("no firewall", { exact: true })).toHaveCount(0)
  await expect(page.getByRole("list", { name: "Incident history" })).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Attention", exact: true })).toHaveCount(0)
})

test("interfaces flag Docker devices that could not be joined instead of hiding them", async ({
  page,
}) => {
  await mockNetwork(page, [], {
    overrides: {
      "/network/links": links.map((l) =>
        l.name === "veth6e4f828"
          ? {
              ...l,
              container: undefined,
              containerImage: undefined,
              dockerJoin: "unresolved",
              dockerJoinReason:
                "Docker's container list could not be read (Cannot connect to the Docker daemon), so the container behind this device is unknown.",
            }
          : l,
      ),
    },
  })
  await page.goto("/network/interfaces")
  await loaded(page)
  await expect(page.getByText("1 Docker device not joined to a container or network")).toBeVisible()
  await expect(page.getByText(/Cannot connect to the Docker daemon/).first()).toBeVisible()
  await page
    .getByRole("radio", { name: /Everything/ })
    .or(page.getByRole("button", { name: /Everything/ }))
    .first()
    .click()
  await expect(page.getByText("container not joined · on docker0")).toBeVisible()
})

test("a device's page reads its driver, offloads, error counters and address origins", async ({
  page,
}) => {
  await mockNetwork(page, [], {
    overrides: {
      "/network/links": links.map((l) =>
        l.name === "ens3"
          ? {
              ...l,
              addresses: (l.addresses as Record<string, unknown>[]).map((a, i) =>
                i === 0 ? { ...a, dynamic: true, origin: "dhcp", validSeconds: 83020 } : a,
              ),
            }
          : l,
      ),
    },
  })
  const device = await openDevice(page, "ens3")
  const errors = device.locator("[data-slot=group-section]").filter({ hasText: "Link errors" })
  await expect(errors.getByText("CRC errors (received)")).toBeVisible()
  await expect(errors.getByText("41")).toBeVisible()
  await choosePageView(page, "Addresses")
  await expect(device.getByText(/from DHCP, valid 23 h 3 min/)).toBeVisible()
  await choosePageView(page, "Settings")
  const driver = device.locator("[data-slot=setting]").filter({ hasText: "Driver" })
  await expect(driver.getByText("virtio_net 1.0.0")).toBeVisible()
  await expect(driver.getByText("0000:00:03.0")).toBeVisible()
  await expect(driver.getByRole("list", { name: "Offloads" })).toContainText(
    "rx-checksumming · fixed",
  )
})

const gone = {
  name: "gone",
  kind: "container",
  managed: false,
  image: "busybox",
  pid: 99,
  devices: [],
  readError: "nsenter: cannot open /proc/99/ns/net: No such file or directory",
}

test("namespaces keep a failed item visible and open as their own page", async ({ page }) => {
  await mockNetwork(page, [], { overrides: { "/network/namespaces": [...namespaces, gone] } })
  await page.goto("/network/interfaces")
  await loaded(page)
  await page.getByRole("switch", { name: "Show containers' namespaces" }).click()
  // The card says its devices are unknown, not that it has none; why is its page's.
  await expect(page.getByText("devices unknown")).toBeVisible()
  await page.getByRole("link", { name: "Inspect gone" }).click()
  await expect(page).toHaveURL(/\/network\/interfaces\/namespaces\/container\/gone$/)
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(page.getByText("Its devices could not be read")).toBeVisible()
  await expect(page.getByText(/nsenter: cannot open/)).toBeVisible()
  await page.getByRole("link", { name: "Interfaces", exact: true }).first().click()
  await expect(page).toHaveURL(/\/network\/interfaces$/)

  await page.getByRole("link", { name: "Inspect lab" }).click()
  await expect(page).toHaveURL(/\/network\/interfaces\/namespaces\/named\/lab$/)
  const about = page.getByRole("region", { name: "About lab" })
  await expect(about).toContainText("a named namespace")
  await expect(about).toContainText("made here")
  await expect(page.getByText("192.168.50.20/24").first()).toBeVisible()
  await choosePageView(page, /^Routes/)
  await expect(page).toHaveURL(/\/namespaces\/named\/lab\?tab=routes$/)
  await expect(page.getByRole("table", { name: "Namespace routes" })).toContainText("default")
  await page.getByLabel("Route to").fill("1.1.1.1")
  await page.getByRole("button", { name: "Ask" }).click()
  await expect(page.getByLabel("Route answer")).toHaveText(
    "Leaves through lab-n via 192.168.50.1, from 192.168.50.20.",
  )
})

test.describe("a namespace's page", () => {
  test("a namespace keeps the full width and the routes view", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockNetwork(page)
    await page.goto("/network/interfaces/namespaces/named/lab?tab=routes")
    await expect(page.getByRole("region", { name: "About lab" })).toContainText("a named namespace")
    await expect(page.getByRole("tab", { name: /^Routes/ })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    const back = await expectNetworkDetail(page, "namespace", "Interfaces")
    await back.click()
    await expect(page.getByRole("link", { name: "Inspect lab" })).toBeVisible()
    await page.goto("/network/interfaces/namespaces/container/postgres?tab=routes")
    await expect(page.getByRole("region", { name: "About postgres" })).toContainText(
      "a container's namespace",
    )
    await expect(page.getByRole("tab", { name: /^Routes/ })).toHaveAttribute(
      "aria-selected",
      "true",
    )
  })

  test("is one pane on a phone, with no rail and nothing scrolled sideways", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockNetwork(page)
    await page.goto("/network/interfaces/namespaces/container/postgres")
    await expect(page.getByRole("region", { name: "About postgres" })).toBeVisible()
    await expect(page.getByRole("navigation", { name: "Namespaces" })).toBeHidden()
    await expect(page.locator("[data-slot=page-view-picker]")).toContainText("Overview")
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true)
    await expectNetworkDetail(page, "namespace", "Interfaces")
  })

  test("keeps the routes and the question while the namespace list is retried", async ({
    page,
  }) => {
    await mockNetwork(page)
    await page.route(
      "**/api/v1/network/namespaces",
      (route) => json(route, { error: { code: "unavailable", message: "ip netns failed" } }, 503),
      { times: 1 },
    )
    await page.goto("/network/interfaces/namespaces/named/lab?tab=routes")
    const about = page.getByRole("region", { name: "About lab" })
    const actions = about.getByRole("button", { name: "More actions for lab" })
    const failure = page.getByRole("alert").filter({ hasText: "Could not read the namespace list" })
    await expect(failure).toContainText("ip netns failed")
    await expect(about).toContainText("List unavailable")
    await expect(about).not.toContainText("Not listed")
    await expect(actions).toHaveCount(0)
    await expect(page.getByRole("table", { name: "Namespace routes" })).toContainText("default")
    await page.getByLabel("Route to").fill("1.1.1.1")
    await failure.getByRole("button", { name: "Try again" }).click()
    await expect(failure).toHaveCount(0)
    await expect(about).toContainText("made here")
    await expect(page.getByLabel("Route to")).toHaveValue("1.1.1.1")
    await actions.click()
    await expect(page.getByRole("menuitem", { name: "Delete" })).toBeVisible()
  })

  test("says a namespace that is not there, with the way back", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await mockNetwork(page)
    await page.goto("/network/interfaces/namespaces/named/nowhere")
    await expect(page.getByText("No namespace named nowhere")).toBeVisible()
    await expect(page.getByRole("link", { name: "Back to the interfaces" })).toHaveAttribute(
      "href",
      "/network/interfaces",
    )
  })
})

test("a later namespaces poll failure keeps the list with a dated retry", async ({ page }) => {
  let reads = 0
  await mockNetwork(page)
  await page.route("**/api/v1/network/namespaces", async (route) => {
    reads++
    return reads === 1
      ? json(route, namespaces)
      : json(route, { error: { code: "unavailable", message: "ip netns failed" } }, 503)
  })
  await page.clock.install()
  await page.goto("/network/interfaces")
  await loaded(page)
  await expect.poll(() => reads).toBe(1)
  await page.clock.fastForward(30_100)
  const warning = page.getByRole("alert").filter({ hasText: "Showing the last known namespaces" })
  await expect(warning).toBeVisible()
  await expect(warning.getByText("ip netns failed")).toBeVisible()
  await expect(page.getByRole("link", { name: "Inspect lab" })).toBeVisible()
})

test("a veth hands off to the namespace it leads into and a container's to the investigator", async ({
  page,
}) => {
  await mockNetwork(page, [], {
    overrides: {
      "/network/links": [
        ...links,
        {
          ...links.find((l) => l.name === "vlan30"),
          name: "lab-h",
          index: 40,
          kind: "veth",
          role: "virtual",
          master: "jd-lab",
          parent: undefined,
          vlanId: undefined,
          peer: "lab-n",
          peerNamespace: "lab",
        },
      ],
    },
  })
  const device = await openDevice(page, "lab-h")
  // Its other end is a line of what it leads to, and that line opens the namespace.
  const away = device.getByRole("region", { name: "Leads to" })
  await expect(away).toContainText("lab-n")
  await expect(away).toContainText("inside lab")
  await away.getByRole("button", { name: "Open namespace lab" }).click()
  // The namespace is a page of its own, and the device that leads into it is a link back.
  await expect(page).toHaveURL(/\/network\/interfaces\/namespaces\/named\/lab$/)
  await expect(page.getByRole("link", { name: "Open lab-h" })).toHaveAttribute(
    "href",
    "/network/interfaces/lab-h",
  )

  const container = await openDevice(page, "veth6e4f828")
  const more = container.getByRole("button", { name: "More for veth6e4f828" })
  const menu = page.getByRole("menu", { name: "More for veth6e4f828" })
  await more.click()
  await expect(menu).not.toHaveAttribute("data-phone-screen")
  await expect(
    page.getByRole("menuitem", { name: "Investigate a connection from postgres" }),
  ).toHaveAttribute("href", "/network/investigate?container=postgres")
  await page.keyboard.press("Escape")
  await expect(menu).toBeHidden()
  await page.setViewportSize({ width: 390, height: 844 })
  await more.click()
  await expectPhoneScreen(menu, "destinations", 390, 844)
  await page.getByRole("menuitem", { name: "Open postgres’s namespace" }).click()
  await expect(page).toHaveURL(/\/network\/interfaces\/namespaces\/container\/postgres$/)
})

test("a managed bridge reads as a switch and a port's VLAN policy is applied and confirmed", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockNetwork(page, mutations)
  const bridge = await openDevice(page, "jd-lab", "Ports")
  const sw = bridge.locator("[data-slot=group-section]").filter({ hasText: "Switch" }).first()
  await expect(sw.getByText("on · 802.1Q")).toBeVisible()
  // Each port is a card that opens that device, with the VLANs it carries on its line.
  const card = bridge.locator("[data-slot=choice-list] > li").filter({ hasText: "vlan30" })
  await expect(card.locator("[data-slot=port-vlans]")).toContainText("native 1")
  await expect(card.getByRole("link", { name: "Open vlan30" })).toHaveAttribute(
    "href",
    "/network/interfaces/vlan30",
  )
  await expect(bridge.getByRole("table", { name: "Forwarding database" })).toContainText(
    "02:42:0a:00:04:02",
  )
  await choosePageView(page, "Settings")
  await expect(bridge.getByText("jd-lab's own VLANs")).toBeVisible()

  const port = await openDevice(page, "vlan30", "Settings")
  const policy = port.getByRole("form", { name: "VLANs" })
  await expect(policy.getByText("VLANs on jd-lab")).toBeVisible()
  await policy.getByLabel("Native VLAN").fill("10")
  await policy.getByLabel("Tagged VLANs").fill("20, 30-31")
  await saveBar(page).getByRole("button", { name: /^Save/ }).click()
  const confirm = page
    .getByRole("alertdialog")
    .or(page.getByRole("dialog").filter({ hasText: "Take VLAN 1 off vlan30" }))
  await expect(page.getByText("Take VLAN 1 off vlan30")).toBeVisible()
  await confirm.getByRole("button", { name: "Apply", exact: true }).click()
  await expect.poll(() => mutations.length).toBe(1)
  expect(mutations[0]).toEqual({
    method: "PUT",
    path: "/network/links/vlan30/vlans",
    body: {
      vlans: [{ vid: 10, pvid: true, untagged: true }, { vid: 20 }, { vid: 30 }, { vid: 31 }],
    },
  })
})

test("a refused bridge move is previewed with what it would leave behind and cannot be applied", async ({
  page,
}) => {
  await mockNetwork(page, [], {
    overrides: {
      "/network/links/vlan30/master/preview": {
        device: "vlan30",
        allowed: false,
        refusal: "vlan30 is a port of jd-lab, which carries this server's default route",
        persisted: true,
        steps: ["ip link set vlan30 nomaster"],
        effects: [
          {
            kind: "path",
            detail:
              "vlan30 stops receiving the frames jd-lab switches; whatever reached it through jd-lab stops reaching it.",
          },
        ],
      },
    },
  })
  const device = await openDevice(page, "vlan30", "Settings")
  await device.getByRole("combobox", { name: "Bridge membership" }).click()
  await page.getByRole("option", { name: "No bridge" }).click()
  const preview = device.getByLabel("What the move would do")
  await expect(preview.getByText("Refused")).toBeVisible()
  await expect(preview.getByText(/carries this server's default route/)).toBeVisible()
  await expect(preview.getByText(/stops receiving the frames jd-lab switches/)).toBeVisible()
  // The page's one Save is held while the move is refused.
  await expect(saveBar(page).getByRole("button", { name: /^Save/ })).toBeDisabled()
})

test("a VXLAN's readiness names its checks and limits and edits its flood ends", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  const vx = {
    ...links.find((l) => l.name === "wg0"),
    name: "vx42",
    index: 41,
    kind: "vxlan",
    role: "tunnel",
    owner: "just-dashboard",
    managed: true,
    guard: undefined,
    vni: 42,
    remote: "198.51.100.7",
    local: "203.0.113.20",
    port: 4789,
    remotes: ["198.51.100.8"],
    addresses: [],
  }
  await mockNetwork(page, mutations, {
    overrides: {
      "/network/links": [...links, vx],
      "/network/links/vx42/readiness": {
        name: "vx42",
        kind: "vxlan",
        checkedAt: iso(0),
        checks: [
          {
            id: "underlay",
            label: "Underlay device",
            state: "ok",
            detail: "vx42 sends from ens3, which is up with a carrier.",
          },
          {
            id: "route:198.51.100.8",
            label: "Route to 198.51.100.8",
            state: "failed",
            detail:
              "The route to 198.51.100.8 leaves through vx42 itself, so the tunnel would carry its own packets.",
          },
          { id: "mtu", label: "MTU headroom", state: "warning", detail: "set it to 1450 or less" },
        ],
        limits: [
          "VXLAN is neither encrypted nor authenticated: anything that can reach UDP 4789 here can inject frames into the segment.",
        ],
      },
    },
  })
  const device = await openDevice(page, "vx42")
  const checks = device.getByRole("list", { name: "Readiness checks" })
  await expect(checks.getByText("Failing")).toBeVisible()
  await expect(checks.getByText(/leaves through vx42 itself/)).toBeVisible()
  await expect(device.getByText(/neither encrypted nor authenticated/)).toBeVisible()
  // Its far side is drawn: the remote and every further end it floods to.
  const away = device.getByRole("region", { name: "Leads to" })
  await expect(away).toContainText("198.51.100.7")
  await expect(away).toContainText("UDP 4789")
  await expect(away).toContainText("198.51.100.8")
  await choosePageView(page, "Settings")
  const ends = device.getByLabel("Further ends", { exact: true })
  await expect(ends).toHaveValue("198.51.100.8")
  await ends.fill("198.51.100.8, 198.51.100.9")
  const save = saveBar(page).getByRole("button", { name: /^Save/ })
  await save.click()
  await expect.poll(() => mutations.length).toBe(1)
  expect(mutations[0]).toEqual({
    method: "PUT",
    path: "/network/links/vx42/remotes",
    body: { remotes: ["198.51.100.8", "198.51.100.9"] },
  })
  await ends.fill("2001:db8::9")
  await expect(device.getByText("Every end is IPv4, like the remote.")).toBeVisible()
  await expect(save).toBeDisabled()
})

test("bridges, macvlans and dummies explain themselves before they are made", async ({ page }) => {
  const mutations: Mutation[] = []
  await mockNetwork(page, mutations)
  await page.goto("/network/interfaces")
  await loaded(page)
  await page.getByRole("button", { name: "New device", exact: true }).click()
  const form = page.getByRole("dialog")
  await form.getByRole("button", { name: "Make a Macvlan", exact: true }).click()
  await expect(form.getByText(/This server cannot reach them through the card/)).toBeVisible()
  await expect(form.getByText("Provider MAC filtering")).toBeVisible()
  await form.getByRole("button", { name: "Make a Dummy", exact: true }).click()
  await expect(form.getByText("What a dummy is for")).toBeVisible()
  await form.getByRole("button", { name: "Make a Bridge", exact: true }).click()
  await form.getByRole("switch", { name: "Filter by VLAN" }).click()
  await form.getByRole("switch", { name: "Multicast snooping" }).click()
  await form.getByRole("button", { name: /^Create / }).click()
  await expect.poll(() => mutations.length).toBe(1)
  expect(mutations[0].body).toMatchObject({
    kind: "bridge",
    stp: false,
    vlanFiltering: true,
    multicastSnooping: false,
  })
})

test("a dummy's page hands a route into it to the routing page", async ({ page }) => {
  const dummy = {
    ...links.find((l) => l.name === "vlan30"),
    name: "svc0",
    index: 42,
    kind: "dummy",
    role: "virtual",
    master: undefined,
    parent: undefined,
    vlanId: undefined,
    addresses: [{ cidr: "10.255.0.1/32", family: "inet", scope: "global", managed: true }],
  }
  await mockNetwork(page, [], {
    overrides: {
      "/network/links": [...links, dummy],
      "/network/links/svc0/readiness": {
        name: "svc0",
        kind: "dummy",
        checkedAt: iso(0),
        checks: [
          {
            id: "routes",
            label: "Routes into it",
            state: "info",
            detail: "No route sends traffic into svc0.",
          },
        ],
        limits: [],
      },
    },
  })
  const device = await openDevice(page, "svc0")
  await device.getByRole("link", { name: "Route a destination into svc0" }).click()
  await expect(page).toHaveURL(/\/network\/routing/)
  const form = page.getByRole("dialog")
  await expect(form.getByRole("combobox").filter({ hasText: "svc0" })).toBeVisible()
})

for (const tunnel of [
  {
    name: "gre1",
    kind: "gre",
    checks: [
      {
        id: "local",
        label: "Local end",
        state: "failed",
        detail:
          "192.0.2.99 is not an address of this host; packets leave from it anyway and the replies have nowhere to arrive.",
      },
      {
        id: "liveness",
        label: "Traffic received",
        state: "warning",
        detail: "12 packets have arrived since it was made, none within the last fifteen minutes.",
      },
    ],
    limits: [
      "GRE is not encrypted: carry it over WireGuard or IPsec where the path is not trusted.",
    ],
    title: "Underlay and liveness",
    expect: /replies have nowhere to arrive/,
    limit: /GRE is not encrypted/,
  },
  {
    name: "mv0",
    kind: "macvlan",
    checks: [
      {
        id: "isolation",
        label: "Host isolation",
        state: "info",
        detail:
          "This host cannot reach mv0's addresses through ens3, nor mv0 the host's: frames between a macvlan and its parent are never delivered.",
      },
      {
        id: "mac",
        label: "Provider MAC filtering",
        state: "warning",
        detail:
          "ens3 uses virtio_net, a virtual machine's NIC. Cloud providers drop frames from MAC addresses they did not assign.",
      },
    ],
    limits: [
      "Connectivity to the outside network is not probed; these checks read this host only.",
    ],
    title: "Isolation and reach",
    expect: /Cloud providers drop frames/,
    limit: /not probed/,
  },
]) {
  test(`a ${tunnel.kind}'s page shows what this host can establish about it`, async ({ page }) => {
    const device = {
      ...links.find((l) => l.name === "vlan30"),
      name: tunnel.name,
      index: 50,
      kind: tunnel.kind,
      role: tunnel.kind === "gre" ? "tunnel" : "vlan",
      master: undefined,
      vlanId: undefined,
      parent: tunnel.kind === "macvlan" ? "ens3" : undefined,
    }
    await mockNetwork(page, [], {
      overrides: {
        "/network/links": [...links, device],
        [`/network/links/${tunnel.name}/readiness`]: {
          name: tunnel.name,
          kind: tunnel.kind,
          checkedAt: iso(0),
          checks: tunnel.checks,
          limits: tunnel.limits,
        },
      },
    })
    const shown = await openDevice(page, tunnel.name)
    const panel = shown.locator("[data-slot=panel]").filter({ hasText: tunnel.title })
    await expect(panel.getByRole("list", { name: "Readiness checks" })).toContainText(
      tunnel.checks[0].label,
    )
    await expect(panel.getByText(tunnel.expect)).toBeVisible()
    await expect(panel.getByText(tunnel.limit)).toBeVisible()
    // Flood ends are a unicast VXLAN's; no other device's settings offer them.
    await choosePageView(page, "Settings")
    await expect(shown.getByRole("heading", { name: "Device", exact: true })).toBeVisible()
    await expect(shown.getByLabel("Further ends", { exact: true })).toHaveCount(0)
  })
}

test("a failed namespace listener read stays distinct from an empty read", async ({ page }) => {
  await mockNetwork(page)
  const path = "/network/interfaces/namespaces/named/lab"
  await page.goto(path)
  await expect(page.getByText("Nothing listens inside it.")).toBeVisible()
  await page.route("**/api/v1/network/namespaces/lab?*", (route) =>
    json(route, {
      ...namespaceDetail("lab", "named"),
      listenersRead: { state: "failed", reason: "listener query timed out" },
    }),
  )
  await page.reload()
  await expect(page.getByText(/Could not be read: listener query timed out/)).toBeVisible()
  await expect(page.getByText("Nothing listens inside it.")).toHaveCount(0)
  await choosePageView(page, /^Routes/)
  await expect(page).toHaveURL(/lab\?tab=routes$/)
  await expect(page.getByRole("table", { name: "Namespace routes" })).toContainText("default")
})
