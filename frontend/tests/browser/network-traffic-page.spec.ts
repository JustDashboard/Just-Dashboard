import { expectPhoneScreen } from "./phone-screen"
import { choosePageView } from "./page-views"
import { expectNetworkDetail } from "./network-detail"
import { expect as baseExpect, test, type Locator, type Page } from "@playwright/test"
import { json, loaded, type Mutation } from "./network-fixture"
import {
  containerTraffic,
  ebpf,
  ebpfDetail,
  registryDetail,
  shaping,
} from "./network-traffic-maturity-fixture"
import {
  cautious,
  ebpfAttached,
  holdReads,
  openTraffic,
  reader,
} from "./network-traffic-page-fixture"
import { risen } from "./risen"
import { expectTextFits } from "./text-fit"

test.use({ viewport: { width: 1440, height: 900 } })

// The Traffic page as the overhaul left it: an identity line, four views in
// the address, one-line cards, sheets only for forms, and a container's
// traffic and an eBPF program as pages with a way back to their list. What each
// control sends is `network-traffic-maturity.spec.ts`'s and
// `network-sqm.spec.ts`'s; this is the page's shape and where things went.

const expect = baseExpect.configure({ timeout: 15_000 })
test.describe.configure({ timeout: 120_000 })

const top = async (target: Locator) => Math.round((await target.boundingBox())!.y)
const height = async (target: Locator) => Math.round((await target.boundingBox())!.height)
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

for (const viewport of [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
]) {
  test.describe(`at ${viewport.width}`, () => {
    test.use({ viewport })

    test("the page opens on the uplink, with no tile row on any view", async ({ page }) => {
      await openTraffic(page)
      await page.goto("/network/traffic")
      await loaded(page)
      const identity = page.getByRole("region", { name: "About the traffic" })
      await expect(identity).toContainText("ens3")
      await expect(identity).toContainText("Uplink")
      await expect(identity).toContainText(/[\d.]+ [KM]B\/s in, [\d.]+ [KM]B\/s out/)
      await expect(identity).toContainText("sampled every 2s")
      await expect(identity).toContainText("history recorded")
      await expect(identity).toContainText(/read \ds ago/)
      // It is the first thing on the page.
      expect(await top(identity)).toBeLessThan(viewport.width < 640 ? 130 : 80)
      for (const view of ["Budgets", "Shaping", "eBPF programs", "Bandwidth"]) {
        await choosePageView(page, view, true)
        await expect(page.getByRole("tabpanel")).toHaveAccessibleName(new RegExp(view))

        await loaded(page)
        await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
        await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
        expect(await overflow(page), `sideways scroll on ${view}`).toBeLessThanOrEqual(0)
      }
    })

    test("the opening block is where it was before the readings landed", async ({ page }) => {
      await openTraffic(page)
      // The page draws as many devices as it drew last time, so the first
      // visit is the one that teaches it; the second is the one measured.
      await page.goto("/network/traffic")
      await expect(page.getByLabel("ens3 packets")).toBeVisible()
      const gate = await holdReads(page)
      await page.reload()
      const identity = page.getByRole("region", { name: "About the traffic" })
      const context = page.getByRole("group", { name: "Live context" })
      const devices = page.getByRole("region", { name: "Bandwidth by device" })
      const movers = page.getByRole("region", { name: "Traffic by workload" })
      await expect(identity).toContainText("Reading the devices…")
      await expect(identity).toContainText("waiting for the first reading")
      await expect(context).toContainText("Reading the uplink…")
      await expect(
        devices.locator("[data-slot=device-chart] [data-slot=skeleton]").first(),
      ).toBeVisible()
      await risen(page)
      const mark = identity.locator('[data-icon="traffic"]')
      await expect(mark).toBeVisible()
      const before = {
        symbol: await mark.boundingBox(),
        identity: await identity.boundingBox(),
        context: await context.boundingBox(),
        devices: await top(devices),
        movers: await top(movers),
      }
      gate.release()
      await expect(identity).toContainText("history recorded")
      await expect(context).toContainText("packets a second")
      await expect(page.getByLabel("ens3 packets")).toBeVisible()
      await risen(page)
      expect(await identity.boundingBox()).toEqual(before.identity)
      expect(await mark.boundingBox()).toEqual(before.symbol)
      // Incoming and outgoing traffic follow the two series in the chart.
      const directions = await mark.evaluate((svg) =>
        Array.from(svg.querySelectorAll("path"), (path) => getComputedStyle(path).stroke),
      )
      expect(directions).toHaveLength(2)
      expect(directions[0]).not.toBe(directions[1])
      expect(await context.boundingBox()).toEqual(before.context)
      expect(await top(devices)).toBe(before.devices)
      // The devices are drawn as many as last time, each at the height it lands at.
      expect(Math.abs((await top(movers)) - before.movers)).toBeLessThanOrEqual(2)
    })

    test("a budget is one height measured or not, and the next one does not move", async ({
      page,
    }) => {
      await openTraffic(page)
      await page.goto("/network/traffic?tab=budgets")
      const rows = page.locator("[data-slot=budget-row]")
      await expect(rows).toHaveCount(2)
      await risen(page)
      // ens3 is measured, with an estimate; wg0 is not measured at all. The
      // hairline between two budgets belongs to the upper one: a pixel.
      expect(
        Math.abs((await height(rows.nth(0))) - (await height(rows.nth(1)))),
      ).toBeLessThanOrEqual(1)
      await expect(rows.nth(0).getByRole("meter")).toBeVisible()
      await expect(rows.nth(1)).toContainText("Not measured against 5.0 GB in a day")
      await expect(rows.nth(1).getByRole("meter")).toBeVisible()
      expect(await overflow(page)).toBeLessThanOrEqual(0)
    })

    test("a queue is one line whatever it carries, with the evidence on its sheet", async ({
      page,
    }) => {
      await openTraffic(page)
      await page.goto("/network/traffic?tab=shaping")
      const cards = page.getByRole("list", { name: "Queues by device" }).getByRole("listitem")
      await expect(cards).toHaveCount(4)
      await risen(page)
      // ens3 is managed, drifted, with an upload profile and CAKE's delay;
      // wg0 has the kernel's default queue and nothing else to say.
      const heights = await Promise.all([0, 1, 2, 3].map((i) => height(cards.nth(i))))
      expect(new Set(heights).size).toBe(1)
      const gap = (await top(cards.nth(1))) - (await top(cards.nth(0)))
      expect((await top(cards.nth(3))) - (await top(cards.nth(2)))).toBe(gap)
      await expect(cards.nth(0)).toContainText("ens3")
      await expect(cards.nth(0)).toContainText("cake · uplink")
      await expect(cards.nth(0).getByLabel("Upload 18 Mbit/s").first()).toBeAttached()
      await expect(cards.nth(0).getByLabel("Download no limit").first()).toBeAttached()
      await expect(cards.nth(0)).toContainText("differs from saved limits")
      await expect(cards.nth(2)).toContainText("changes refused")
      // None of the evidence hangs under a card.
      await expect(cards.nth(0)).not.toContainText("rtt 50000")
      // The two comparisons are tables from `sm`, and three lines an algorithm on a phone.
      const comparison = page.getByLabel("Congestion control on live sockets")
      await expect(comparison.getByRole("table")).toHaveCount(viewport.width < 640 ? 0 : 2)
      await expect(comparison.getByRole("group", { name: "Now" })).toContainText(
        viewport.width < 640
          ? "round trips half inside 22 ms, 9 in 10 inside 61 ms"
          : "Round trip, half within",
      )
      await cards.nth(0).getByRole("button", { name: "Edit the limits on ens3" }).click()
      const evidence = page.getByRole("dialog").getByLabel("ens3 queue evidence")
      await expect(evidence).toContainText("35 dropped · 900 over limit")
      await expect(evidence).toContainText("rtt 50000 → 100000")
      await expect(evidence).toContainText("Upload CAKE · diffserv4 · dual-srchost")
      expect(await overflow(page)).toBeLessThanOrEqual(0)
    })
  })
}

test("enlarged traffic facts fit whole or give the line to its state", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 770 })
  await openTraffic(page)
  await page.goto("/network/traffic")
  const identity = page.getByRole("region", { name: "About the traffic" })
  const facts = identity.locator("[data-slot=identity-facts]")
  await expect(facts).toContainText("history recorded")
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  await expect(identity.locator("[data-slot=status]")).toBeVisible()
  const cut = () =>
    facts.evaluate((line) => {
      const edge = line.getBoundingClientRect()
      return Array.from(line.querySelectorAll<HTMLElement>("[data-slot=fact]:not([inert])"))
        .filter((fact) => {
          const rect = fact.getBoundingClientRect()
          const track = fact.closest("[data-slot=fact-line]")!.getBoundingClientRect()
          return (
            rect.bottom > edge.bottom + 1 ||
            rect.right > track.right + 1 ||
            fact.scrollWidth > fact.clientWidth + 1
          )
        })
        .map((fact) => fact.textContent)
    })
  await expect.poll(cut).toEqual([])
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(facts.getByText("ens3", { exact: true })).toBeVisible()
  await expect.poll(cut).toEqual([])
})

test("the view and the window are in the address, and survive a reload", async ({ page }) => {
  await openTraffic(page)
  await page.goto("/network/traffic?tab=shaping")
  await expect(page.getByRole("tab", { name: "Shaping" })).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("list", { name: "Queues by device" })).toBeVisible()
  await page.getByRole("tab", { name: "Budgets" }).click()
  await expect(page).toHaveURL(/\/network\/traffic\?tab=budgets$/)
  await page.getByRole("tab", { name: "Bandwidth" }).click()
  await expect(page).toHaveURL(/\/network\/traffic$/)
  await page.getByRole("radio", { name: "24h" }).click()
  await expect(page).toHaveURL(/\/network\/traffic\?window=24h$/)
  await page.reload()
  await expect(page.getByRole("radio", { name: "24h" })).toBeChecked()
  await expect(page.getByLabel("ens3 throughput spread")).toContainText("19 in 20 under ↓ 2.0 MB/s")
  // An unknown view is the first one, not an empty page.
  await page.goto("/network/traffic?tab=queues")
  await expect(page.getByRole("tab", { name: "Bandwidth" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
})

test("nothing on the page says p95, a median or RTT", async ({ page }) => {
  await openTraffic(page)
  for (const path of [
    "/network/traffic",
    "/network/traffic?window=24h",
    "/network/traffic?tab=shaping",
  ]) {
    await page.goto(path)
    await loaded(page)
    if (path.endsWith("24h")) await expect(page.getByLabel("ens3 throughput spread")).toBeVisible()
    if (path.endsWith("shaping")) {
      await expect(page.getByRole("columnheader", { name: "Round trip, half within" })).toHaveCount(
        2,
      )
    }
    await expect(page.locator("[data-slot=page]")).not.toContainText(
      /\bp(50|90|95|99)\b|[Mm]edian|RTT/,
    )
  }
})

test("a read-only account sees every reading and no control it cannot use", async ({ page }) => {
  const mutations: Mutation[] = []
  await openTraffic(page, { mutations, session: reader })
  await page.goto("/network/traffic")
  await loaded(page)
  await expect(page.getByRole("region", { name: "Traffic by program" })).toContainText(
    "an administrator’s to see",
  )
  await page.getByRole("tab", { name: "Budgets" }).click()
  await expect(page.locator("[data-slot=budget-row]")).toHaveCount(2)
  await expect(page.getByRole("button", { name: "Set a transfer budget" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /Budget on/ })).toHaveCount(0)
  await page.getByRole("tab", { name: "Shaping" }).click()
  await expect(page.getByRole("switch", { name: "Use BBR congestion control" })).toBeDisabled()
  await expect(page.getByRole("button", { name: /Queue on/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /Edit the limits/ })).toHaveCount(0)
  // The evidence is still theirs to read, on a sheet with no form in it.
  await page.getByRole("button", { name: "Open the queue on ens3" }).click()
  const sheet = page.getByRole("dialog")
  await expect(sheet.getByLabel("ens3 queue evidence")).toContainText("rtt 50000 → 100000")
  await expect(sheet.getByRole("textbox")).toHaveCount(0)
  await expect(sheet.getByRole("switch")).toHaveCount(0)
  await expect(sheet.getByRole("button", { name: "Apply" })).toHaveCount(0)
  await sheet.getByRole("button", { name: "Close", exact: true }).first().click()
  await page.getByRole("tab", { name: "eBPF programs" }).click()
  await expect(page.getByRole("link", { name: /, program 9101$/ })).toBeVisible()
  expect(mutations).toEqual([])
})

test("clearing is offered only to an account that may clear", async ({ page }) => {
  await openTraffic(page, { session: cautious })
  await page.goto("/network/traffic?tab=budgets")
  await page.getByRole("button", { name: "Budget on ens3" }).click()
  await expect(page.getByRole("menuitem", { name: "Change" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Clear" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await page.getByRole("tab", { name: "Shaping" }).click()
  await page.getByRole("button", { name: "Queue on ens3" }).click()
  await expect(page.getByRole("menuitem", { name: "Edit limits" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Clear limits" })).toHaveCount(0)
})

test("a budget's menu changes that budget, the device fixed", async ({ page }) => {
  const mutations: Mutation[] = []
  await openTraffic(page, { mutations })
  await page.goto("/network/traffic?tab=budgets")
  await page.getByRole("button", { name: "Budget on ens3" }).click()
  await page.getByRole("menuitem", { name: "Change" }).click()
  const sheet = page.getByRole("dialog")
  await expect(sheet.getByRole("combobox")).toHaveCount(0)
  await expect(sheet.getByLabel("Budget", { exact: true })).toHaveValue("1.0 TB")
  await expect(sheet).toContainText("830.0 GB of 1.0 TB")
  await expect(sheet).toContainText("40.0 GB estimated")
  await expect(sheet.getByRole("radio", { name: "month" })).toBeChecked()
  await sheet.getByLabel("Budget", { exact: true }).fill("2 TB")
  await sheet.getByRole("button", { name: "Set budget" }).click()
  await expect
    .poll(() => mutations.find((m) => m.method === "PUT"))
    .toEqual({
      method: "PUT",
      path: "/network/traffic/quotas/ens3",
      body: { period: "month", direction: "both", limitBytes: 2 * 2 ** 40 },
    })
  await expect(sheet).toHaveCount(0)
})

test("no budget, a failed read and a missing tool are each said with their next step", async ({
  page,
}) => {
  await openTraffic(page, {
    overrides: {
      "/network/traffic/quotas": [],
      "/network/ebpf": { ...ebpf, installed: false, package: "bpftool" },
    },
    fail: ["/network/shaping"],
  })
  await page.goto("/network/traffic?tab=budgets")
  await expect(page.getByText("No device has a transfer budget")).toBeVisible()
  await page.getByRole("button", { name: "Set a budget", exact: true }).click()
  await expect(page.getByRole("form", { name: "Set a transfer budget" })).toBeVisible()
  await page.keyboard.press("Escape")
  await page.getByRole("tab", { name: "Shaping" }).click()
  await expect(page.getByRole("region", { name: "Queues" })).toContainText(
    "/network/shaping could not be read",
  )
  await expect(
    page.getByRole("region", { name: "Queues" }).getByRole("button", { name: "Try again" }),
  ).toBeVisible()
  // The comparison is another read, and still drawn.
  await expect(page.getByLabel("Congestion control on live sockets")).toContainText("bbr")
  await page.getByRole("tab", { name: "eBPF programs" }).click()
  await expect(page.getByText("bpftool is not installed")).toBeVisible()
  await expect(page.getByRole("button", { name: "Install bpftool" })).toBeVisible()
})

test("the eBPF figures are one line, the type is in the address, and a program is a page", async ({
  page,
}) => {
  await openTraffic(page, { overrides: { "/network/ebpf": ebpfAttached } })
  await page.goto("/network/traffic?tab=ebpf")
  await expect(page.getByLabel("eBPF inventory")).toHaveText(
    "4 programs of 3 types · 20.0 KB of locked memory · 1 attachment on ens3 · 41 cgroup attachments",
  )
  const table = page.getByRole("table", { name: "Loaded eBPF programs" })
  await expect(table.getByRole("row")).toHaveCount(5)
  await expect(page.getByRole("region", { name: "Attached to devices" })).toContainText(
    "xdp_drop_bad · program 77",
  )
  await page.getByRole("button", { name: /cgroup_skb/ }).click()
  await expect(page).toHaveURL(/tab=ebpf&type=cgroup_skb$/)
  await expect(table.getByRole("row")).toHaveCount(3)
  await page.getByRole("link", { name: /, program 9101$/ }).click()
  await expect(page).toHaveURL(/\/network\/traffic\/ebpf\/9101\?type=cgroup_skb$/)
  const identity = page.getByRole("region", { name: "About program 9101" })
  await expect(identity).toContainText("jd_flow_egress")
  await expect(identity).toContainText("attached in 2 places")
  await expect(identity).toContainText("this dashboard’s observer")
  await expect(page.getByLabel("Program 9101 in the kernel")).toContainText(
    "4,096 B, 2,100 B native · 512 instructions verified",
  )
  await expect(page.getByLabel("Program 9101 in the kernel")).toContainText("Timing unavailable")
  await expect(page.getByRole("region", { name: "Where program 9101 is attached" })).toContainText(
    "/sys/fs/cgroup/system.slice",
  )
  await expect(page.getByRole("region", { name: "Maps of program 9101" })).toContainText(
    "jd_events",
  )
  await expectNetworkDetail(page, "program", "eBPF programs")
  await page.getByRole("link", { name: "eBPF programs" }).click()
  await expect(page).toHaveURL(/\/network\/traffic\?tab=ebpf&type=cgroup_skb$/)
  await expect(table.getByRole("row")).toHaveCount(3)
})

test("a long cgroup path wraps above the attachment type and can be copied on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await openTraffic(page)
  const path = "/sys/fs/cgroup/system.slice/docker-" + "a".repeat(64) + ".scope"
  await page.route("**/api/v1/network/ebpf/9101", (route) =>
    json(route, { ...ebpfDetail, cgroups: [{ ...ebpfDetail.cgroups[0], cgroup: path }] }),
  )
  await page.goto("/network/traffic/ebpf/9101")
  const row = page.getByRole("listitem").filter({ hasText: path })
  const value = row.getByText(path, { exact: true })
  await expect(value).toBeVisible()
  expect(await value.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  const code = await value.boundingBox()
  const tag = await row.getByText("cgroup_inet_egress", { exact: true }).boundingBox()
  expect(tag!.y).toBeGreaterThan(code!.y + code!.height)
  await expect(row.getByRole("button", { name: "Copy cgroup path " + path })).toBeVisible()
})

test("a program search narrows the selected type and Back returns to its row", async ({ page }) => {
  await openTraffic(page, { overrides: { "/network/ebpf": ebpfAttached } })
  const list = "/network/traffic?tab=ebpf&window=1h&type=cgroup_skb"
  await page.goto(list)
  const search = page.getByRole("textbox", { name: "Search eBPF programs" })
  const table = page.getByRole("table", { name: "Loaded eBPF programs" })
  await search.fill("xdp")
  await expect(table).toContainText("No program matches.")
  await search.fill("CGROUP")
  await expect(table.getByRole("link")).toHaveCount(2)
  await search.fill("JD_FLOW")
  await expect(table.getByRole("link")).toHaveCount(1)
  await search.fill("9101")
  await expect(page.getByLabel("eBPF inventory")).toContainText("4 programs of 3 types")
  await expect(page.getByText("1 of 4", { exact: true })).toBeVisible()
  const row = table.getByRole("link", { name: /, program 9101$/ })
  await row.press("Enter")
  await expect(page).toHaveURL(/\/ebpf\/9101\?window=1h&type=cgroup_skb$/)
  await page.getByRole("link", { name: "eBPF programs" }).click()
  await expect(page).toHaveURL(list)
  await expect(search).toHaveValue("9101")
  await expect(row).toBeFocused()
  await search.press("Escape")
  await expect(table.getByRole("link")).toHaveCount(2)
})

test("a program that is gone and an address that is no program say so", async ({ page }) => {
  await openTraffic(page)
  await page.route("**/api/v1/network/ebpf/4242", (route) =>
    json(route, { error: { code: "not_found", message: "no such program" } }, 404),
  )
  await page.goto("/network/traffic/ebpf/4242")
  await expect(page.getByText("No program with ID 4242 is loaded")).toBeVisible()
  await expect(page.getByRole("link", { name: "Back to the programs" })).toHaveAttribute(
    "href",
    "/network/traffic?tab=ebpf",
  )
  await page.goto("/network/traffic/ebpf/caddy")
  await expect(page.getByText("That is not a program ID")).toBeVisible()
})

test("a container's traffic is a page on the window the charts were set to", async ({ page }) => {
  const asked: URL[] = []
  page.on("request", (r) => {
    if (r.url().includes("/traffic/containers/")) asked.push(new URL(r.url()))
  })
  await openTraffic(page)
  await page.goto("/network/traffic?window=24h")
  const band = page.getByRole("region", { name: "Traffic by container" })
  await band.getByRole("link", { name: /\bpostgres\b/ }).click()
  await expect(page).toHaveURL(/\/network\/traffic\/containers\/postgres\?window=24h$/)
  await expect.poll(() => asked.at(-1)?.searchParams.get("window")).toBe("24h")
  const identity = page.getByRole("region", { name: "About postgres" })
  await expect(identity).toContainText("running")
  await expect(identity).toContainText("registry:2")
  await expect(identity).toContainText("infra/registry")
  await expect(identity).toContainText("on infra_default")
  await expect(identity.getByRole("link", { name: "Container" })).toHaveAttribute(
    "href",
    `/docker/containers/${"a".repeat(64)}`,
  )
  await expect(page.getByLabel("What postgres moved")).toHaveText(
    /↓ 190\.7 MB ↑ 85\.8 MB in the last day · Latest sample (?:just now|\d+[smhd] ago) ↓ 48\.8 KB\/s ↑ 19\.5 KB\/s/,
  )
  await expect(page.getByRole("region", { name: "Who postgres talked to" })).toContainText(
    "198.51.100.99",
  )
  await expectNetworkDetail(page, "container", "Traffic")
  await page.getByRole("radio", { name: "7d" }).click()
  await expect(page).toHaveURL(/\/network\/traffic\/containers\/postgres\?window=7d$/)
  await expect.poll(() => asked.at(-1)?.searchParams.get("window")).toBe("7d")
  await page.getByRole("main").getByRole("link", { name: "Traffic", exact: true }).click()
  await expect(page).toHaveURL(/\/network\/traffic\?window=7d$/)
})

test("direct traffic details read just their item, even on a wide screen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openTraffic(page)
  const lists: string[] = []
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (["/api/v1/network/ebpf", "/api/v1/network/traffic/containers"].includes(path))
      lists.push(path)
  })
  await page.goto("/network/traffic/containers/postgres?window=24h")
  await expect(page.getByRole("region", { name: "About postgres" })).toContainText("running")
  await expectNetworkDetail(page, "container", "Traffic")
  await page.getByRole("button", { name: "Container traffic shortcuts" }).click()
  const help = page.getByRole("dialog", { name: "Container traffic shortcuts" })
  await expect(help).toContainText("Refresh data")
  await expect(help).not.toContainText(/Move between items|Jump to a name|Open item|Find/)
  await page.keyboard.press("Escape")
  await expect(help).toBeHidden()
  await page.keyboard.press("Control+k")
  await expect(page.getByRole("option", { name: /Refresh Container traffic/ })).toBeVisible()
  await expect(page.getByRole("option", { name: /Find in Container traffic/ })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await page.goto("/network/traffic/ebpf/9101?type=cgroup_skb")
  await expect(page.getByRole("region", { name: "About program 9101" })).toContainText(
    "jd_flow_egress",
  )
  await expectNetworkDetail(page, "program", "eBPF programs")
  expect(lists).toEqual([])
})

test("a container with nothing recorded offers a longer window, and a reader sees no peers", async ({
  page,
}) => {
  await openTraffic(page, { session: reader })
  await page.goto("/network/traffic/containers/registry")
  await expect(page.getByRole("region", { name: "Who registry talked to" })).toContainText(
    "an administrator’s to see",
  )
  await page.route("**/api/v1/network/traffic/containers/gone**", (route) =>
    json(route, { error: { code: "not_found", message: "nothing is recorded for gone" } }, 404),
  )
  await page.goto("/network/traffic/containers/gone")
  await expect(page.getByText("Nothing is recorded for gone in the last hour")).toBeVisible()
  await page.getByRole("radio", { name: "24h" }).click()
  await expect(page.getByText("Nothing is recorded for gone in the last day")).toBeVisible()
})

test.describe("at a phone's width", () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test("one chart follows the device picker and all rates follow the same window", async ({
    page,
  }) => {
    await openTraffic(page)
    await page.goto("/network/traffic")
    const devices = page.getByRole("region", { name: "Bandwidth by device" })
    const chart = devices.locator("[data-slot=device-chart]")
    const picker = page.getByRole("combobox", { name: "Chart device" })
    await expect(chart).toHaveCount(1)
    await expect(picker).toContainText("ens3")
    await expect(chart.getByRole("columnheader", { name: "Now" })).toBeVisible()
    const range = devices.getByRole("radio", { name: "6h" })
    await range.click()
    const rates = devices.getByRole("list", { name: /Other devices.*last averages/ })
    for (const name of ["wg0", "tailscale0", "ens3"]) {
      await picker.click()
      await page.getByRole("option", { name: new RegExp(`^${name}`) }).click()
      await expect(picker).toContainText(name)
      await expectTextFits(picker.getByText(name, { exact: true }))
      await expect(chart).toHaveCount(1)
      await expect(chart.getByLabel(`${name} throughput spread`)).toContainText("19 in 20")
      await expect(chart.getByRole("columnheader")).toHaveText([
        "Series",
        "Min",
        "Mean",
        "Max",
        "Last average",
      ])
      await expect(rates.getByText(name, { exact: true })).toHaveCount(0)
      await expect(rates).toContainText(/↓ [\d.]+ [KM]B\/s\s*↑ [\d.]+ [KM]B\/s/)
      await expect(rates).toContainText("No samples")
      await expect(range).toBeChecked()
      await expect(page).toHaveURL(/\?window=6h$/)
    }
    expect(await overflow(page)).toBeLessThanOrEqual(0)
    await page.setViewportSize({ width: 1280, height: 900 })
    await expect(picker).toHaveCount(0)
    await expect(chart.nth(1)).toBeVisible()
    await expect(range).toBeChecked()
  })

  test("a container distinguishes its last average from a dated sample", async ({ page }) => {
    await openTraffic(page)
    // A stale pair has no current rate, while the recorded buckets still have averages.
    const lastSeen = Math.floor(Date.now() / 1000) - 7200
    await page.route("**/api/v1/network/traffic/containers/registry**", (route) =>
      json(route, {
        ...registryDetail,
        lastSeen,
        rxRate: 0,
        txRate: 0,
        windowSeconds: 6 * 3600,
        series: registryDetail.series.map((point, i, all) => ({
          ...point,
          t: lastSeen - (all.length - 1 - i) * 120,
        })),
      }),
    )
    await page.goto("/network/traffic/containers/registry?window=6h")
    const chart = page.locator("[data-slot=container-chart]")
    await expect(chart.getByRole("columnheader", { name: "Last average" })).toBeVisible()
    await expect(chart.getByRole("columnheader", { name: "Now" })).toHaveCount(0)
    await expect(chart.getByRole("row", { name: /^In\b/ }).getByRole("cell").last()).toHaveText(
      "19.5 KB/s",
    )
    await expect(chart.getByLabel("What registry moved")).toContainText(
      "Latest sample 2h ago ↓ 0 B/s ↑ 0 B/s",
    )
    await chart.getByRole("button", { name: "How the traffic rates differ" }).click()
    await expect(page.getByRole("dialog", { name: "How the traffic rates differ" })).toContainText(
      "only one reading or the latest is too old",
    )
    expect(await overflow(page)).toBeLessThanOrEqual(0)
  })

  test("program timing needs a measurement and keeps the kernel setting in Help", async ({
    page,
  }) => {
    await openTraffic(page)
    await page.goto("/network/traffic/ebpf/9101")
    const facts = page.getByLabel("Program 9101 in the kernel")
    await expect(facts).toContainText("Time per run")
    await expect(facts).toContainText("Timing unavailable")
    await expect(facts).not.toContainText("0 ns")
    await expect(facts).not.toContainText("kernel.bpf_stats_enabled")
    await facts.getByRole("button", { name: "How the kernel times eBPF programs" }).click()
    const help = page.getByRole("dialog", { name: "How the kernel times eBPF programs" })
    await expect(help).toContainText("kernel.bpf_stats_enabled")
    await expect(help).toContainText("overhead")
    await page.keyboard.press("Escape")
    let avgRunNs = 0
    await page.route("**/api/v1/network/ebpf/9101", (route) =>
      json(route, { ...ebpfDetail, avgRunNs, runCount: 8 }),
    )
    await page.reload()
    await expect(facts).toContainText("Timing unavailable")
    await expect(facts).not.toContainText("0 ns")
    avgRunNs = 42
    await page.reload()
    await expect(facts).toContainText("42 ns over 8 runs")
  })

  test("a container search includes quiet names, keeps the total and returns to the exact range", async ({
    page,
  }) => {
    const quiet = {
      ...containerTraffic.containers[0],
      name: "quiet",
      rxBytes: 0,
      txBytes: 0,
      rxRate: 0,
      txRate: 0,
    }
    await openTraffic(page, {
      overrides: {
        "/network/traffic/containers": {
          ...containerTraffic,
          containers: [...containerTraffic.containers, quiet],
        },
      },
    })
    const to = Math.floor(Date.now() / 1000) - 600
    const span = `from=${to - 7200}&to=${to}`
    await page.goto(`/network/traffic?${span}`)
    const band = page.getByRole("region", { name: "Traffic by container" })
    const search = band.getByRole("textbox", { name: "Search containers" })
    await expect(band.getByRole("button", { name: "Show all 8" })).toBeVisible()
    const header = band.locator("[data-slot=panel-header]")
    const total = await header.innerText()
    await search.fill("missing")
    await expect(band).toContainText("No container matches.")
    await search.fill("QUIET")
    await expect(band.getByRole("link", { name: /^quiet/ })).toBeVisible()
    await search.fill("REGI")
    const row = band.getByRole("link", { name: /^registry/ })
    await expect(row).toHaveAttribute(
      "href",
      `/network/traffic/containers/registry?${span}&window=6h`,
    )
    await expect(band.locator("[data-slot=rank-share]")).toHaveText("4%")
    expect(await header.innerText()).toBe(total)
    expect(await overflow(page)).toBeLessThanOrEqual(0)
    await row.click()
    await expect(page.getByRole("radio", { name: "6h" })).toHaveAttribute("aria-checked", "true")
    await page.getByRole("main").getByRole("link", { name: "Traffic", exact: true }).click()
    await expect(page).toHaveURL(`/network/traffic?${span}`)
    await expect(search).toHaveValue("REGI")
    await expect(row).toBeFocused()
    await expect(row).toBeInViewport()
    await band.getByRole("button", { name: "Clear the search" }).click()
    await band.getByRole("button", { name: "Show all 8" }).click()
    const menu = page.getByRole("menu", { name: "Show all 8" })
    await expectPhoneScreen(menu, "destinations", 390, 844)
    await expect(menu.getByRole("menuitem")).toHaveCount(9)
    await expect(menu.getByRole("menuitem", { name: /^quiet/ })).toBeVisible()
    await menu.getByRole("menuitem", { name: /^registry/ }).click()
    await expect(page).toHaveURL(`/network/traffic/containers/registry?${span}&window=6h`)
  })

  test("a container and a program each have one pane and never scroll sideways", async ({
    page,
  }) => {
    await openTraffic(page)
    await page.goto("/network/traffic/containers/postgres")
    await expect(page.getByRole("region", { name: "Who postgres talked to" })).toContainText(
      "198.51.100.99",
    )
    await expectNetworkDetail(page, "container", "Traffic")
    expect(await overflow(page)).toBeLessThanOrEqual(0)
    await page.goto("/network/traffic/ebpf/9101")
    await expect(page.getByRole("region", { name: "Maps of program 9101" })).toContainText(
      "jd_events",
    )
    await expectNetworkDetail(page, "program", "eBPF programs")
    expect(await overflow(page)).toBeLessThanOrEqual(0)
  })

  test("the shaping sheet shows its evidence and its form without scrolling sideways", async ({
    page,
  }) => {
    await openTraffic(page, {
      overrides: {
        "/network/shaping": { ...shaping, devices: shaping.devices.slice(0, 1) },
      },
    })
    await page.goto("/network/traffic?tab=shaping")
    await page.getByRole("button", { name: "Edit the limits on ens3" }).click()
    const sheet = page.getByRole("dialog")
    await expect(sheet.getByLabel("ens3 queue evidence")).toBeVisible()
    await expect(sheet.getByLabel("Upload limit")).toHaveValue("18")
    expect(await overflow(page)).toBeLessThanOrEqual(0)
  })
})
