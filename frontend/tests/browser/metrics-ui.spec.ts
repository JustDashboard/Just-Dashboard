import { expect, test, type Page } from "@playwright/test"
import { history, host, mockHost, snapshot, storageBox } from "./host-fixture"
import { expectPressBoxes } from "./press-box"
import { expectTextFits } from "./text-fit"
import { risen } from "./risen"
import { gpus, mockGpuHost } from "./gpu-fixture"

const recordWorkspace = process.env.JD_WORKSPACE_VIDEO === "1"
test.use({ video: recordWorkspace ? "on" : "off" })

/**
 * The metrics page after its overhaul, against a mocked host.
 *
 * What is checked is the shape the redesign settled on and the features it
 * added, not the chart library: every block on the page is plain, the
 * interfaces included. The readings show current use and the charts show
 * what it did, memory and swap are a bar and one line each, the top processes
 * are a ranked list whose names open their pages, the moments list groups what
 * happened together and pins or zooms it, a zoom is a link, the
 * window exports as a file, and the live feed can be paused.
 * The screenshots at 1280 and 1720 are the eyes the assertions do not have.
 */

test.beforeEach(async ({ page }) => {
  await mockHost(page)
})

/**
 * §2 lets a table keep a frame, for the scroll region it owns. Metrics has none
 * left: the interfaces were its one table and are drawn as the filesystems are
 * since 0.8, so every block in the page's flow is on the page's own ground.
 */
async function framedBlocks(page: Page) {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll("[data-slot=page] [data-slot=panel]:not([data-plain])"),
    ).map((el) => el.outerHTML.slice(0, 120)),
  )
}

test("the metrics page is readings on the page, not boxes", async ({ page }) => {
  await page.goto("/metrics")
  await expect(page.getByRole("heading", { name: "Metrics" })).toHaveClass(/sr-only/)
  await expect(page.getByText("CPU 97%", { exact: true })).toBeVisible({ timeout: 20_000 })

  // The socket provides the readings and the full charts show the selected range.
  const lines = page.getByTestId("metrics-readings").locator("[data-slot=reading-line]")
  await expect(lines).toHaveCount(5)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(lines.filter({ hasText: "Memory" })).toContainText("free")
  await expect(lines.locator("svg[role=img]")).toHaveCount(0)
  const levels = { CPU: "23", Memory: "56", Load: "23", "Disk busy": "12" }
  for (const [name, value] of Object.entries(levels)) {
    await expect(lines.getByRole("meter", { name, exact: true })).toHaveAttribute(
      "aria-valuenow",
      value,
    )
  }
  await expect(lines.filter({ hasText: "Network" }).getByRole("meter")).toHaveCount(0)
  const range = page.getByRole("radiogroup", { name: "Chart time range" })
  await expect(range.getByRole("radio", { name: "1h" })).toBeChecked()
  await expect(page.getByText("Last hour", { exact: true })).toHaveCount(0)
  await expect(page.getByRole("img", { name: "4 cores, the busiest at 31%" })).toBeVisible()

  // Nothing draws a frame: the readings, the charts and the interfaces are all
  // on the page's own ground.
  expect(await framedBlocks(page), "a framed block").toEqual([])

  // What the machine is made of is the first visible row, and no sentence
  // stands above it: how to pin a moment is in the shortcuts.
  await expect(page.getByText("AMD EPYC 7B13")).toBeVisible()
  await expect(page.getByText("sampled every 15s, kept 7d")).toBeVisible()
  await expect(page.getByText("Click a chart to pin a moment")).toHaveCount(0)
  const identity = page.getByRole("region", { name: "About this machine" })
  await expect(identity.getByRole("button", { name: "Metrics shortcuts" })).toBeVisible()
  await expect(identity.getByRole("button", { name: "Export CSV" })).toBeEnabled()
  await expect(identity.getByRole("link", { name: "Alerts" })).toHaveAttribute(
    "href",
    "/metrics/alerts",
  )
  await expect(identity.locator("[data-slot=identity-state]")).toContainText("Live")
  await expect(identity.locator("[data-slot=identity-facts]")).toContainText("16 GB memory")

  // The failed deploy is a moment.
  await expect(page.getByText("api deploy failed")).toBeVisible()

  // Top processes from the process table, ordered by CPU by default: a
  // ranked list, each name the way to that process's own page.
  const processes = page.locator("[data-slot=panel]", {
    has: page.getByRole("heading", { name: "Top processes" }),
  })
  const ranked = processes.locator("[data-slot=rank-row]")
  await expect(ranked.first()).toContainText("postgres")
  await expect(ranked.first().locator("[data-slot=rank-value]")).toHaveText("12.4%")
  await expect(
    ranked.first().getByRole("link", { name: "Open postgres, process 1204" }),
  ).toHaveAttribute("href", "/processes/1204")
  // One line a process, every row the same height.
  const heights = await ranked.evaluateAll((rows) =>
    rows.map((row) => row.getBoundingClientRect().height),
  )
  expect(new Set(heights)).toEqual(new Set([32]))
  // The block holds eight rows, waiting or read, and a server fills them: no
  // band of nothing stands between the last process and the section under it.
  await expect(ranked).toHaveCount(8)
  const last = (await ranked.last().boundingBox())!
  const processor = (await page.getByRole("heading", { name: "Processor" }).boundingBox())!
  expect(processor.y - (last.y + last.height)).toBeLessThan(96)

  // One section per resource, in the order a reader asks about them.
  const sections = await page
    .locator("[data-slot=page] > section > [data-slot=panel-header] h2")
    .evaluateAll((heads) => heads.map((h) => h.textContent))
  expect(sections).toEqual(["Resources", "Processor", "Memory", "Network", "Storage", "Saturation"])

  // Sensors appear beside the cores, hottest first.
  await expect(page.getByRole("heading", { name: "Temperatures" })).toBeVisible()
  await expect(page.getByText("nvme_Composite")).toBeVisible()
})

test("live host readings keep zero distinct from a missing source across frames", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  const idle = {
    ...snapshot,
    cpu: { ...snapshot.cpu, totalPercent: 0, perCore: [0, 0, 0, 0] },
    net: snapshot.net.map((n) => ({ ...n, recvRate: 0, sendRate: 0 })),
    mounts: snapshot.mounts.map((m) => ({ ...m, readRate: 0, writeRate: 0, busyPercent: 0 })),
  }
  let send: ((data: typeof snapshot) => void) | undefined
  await page.routeWebSocket("**/api/v1/system/stream**", (socket) => {
    send = (data) => socket.send(JSON.stringify({ type: "metrics", data }))
    socket.send(JSON.stringify({ type: "host", data: host }))
    send({ ...idle, net: [], mounts: [] })
  })
  await page.goto("/metrics")
  const lines = page.getByTestId("metrics-readings")
  const rows = lines.locator("[data-slot=reading-line]")
  await expect(rows).toHaveCount(5)
  await expect(rows.nth(0)).toContainText("0.0% busy")
  await expect(lines.getByText("Not reported", { exact: true })).toHaveCount(2)
  await expect(lines.getByRole("meter", { name: "Disk busy" })).toHaveCount(0)
  const top = await rows.first().boundingBox()
  send!(idle)
  await expect(rows.nth(3)).toContainText(/0\sB\/s in/)
  await expect(rows.nth(4)).toContainText(/0\sB\/s · 0% busy/)
  await expect(lines.getByRole("meter", { name: "Disk busy" })).toHaveAttribute(
    "aria-valuenow",
    "0",
  )
  send!(snapshot)
  await expect(rows.nth(4)).toContainText(/5\.1\sMB\/s · 12% busy/)
  await expect(rows.first()).toContainText("23.4% busy")
  expect((await rows.first().boundingBox())!.height).toBe(top!.height)
  await expect(lines.getByRole("link")).toHaveCount(0)
})

test("an empty history still shows current use on named meters", async ({ page }) => {
  // Disk I/O reports a rate, but its meter measures busy time.
  await page.route("**/api/v1/system/metrics/history**", (route) =>
    route.fulfill({ json: { ...history(Date.now() - 3_600_000, Date.now(), 20), points: [] } }),
  )
  await page.goto("/metrics")
  const tiles = page.getByTestId("metrics-readings").locator("[data-slot=reading-line]")
  await expect(tiles).toHaveCount(5)
  const meters = tiles.getByRole("meter")
  await expect(meters).toHaveCount(4)
  expect(
    await meters.evaluateAll((all) => all.map((meter) => meter.getAttribute("aria-label"))),
  ).toEqual(["CPU", "Memory", "Load", "Disk busy"])
  await expect(tiles.getByRole("meter", { name: "Disk busy" })).toHaveAttribute(
    "aria-valuenow",
    "12",
  )
})

test("each resource reads what it is now beside what it did", async ({ page }) => {
  await page.goto("/metrics")
  await expect(page.getByText("CPU 97%", { exact: true })).toBeVisible({ timeout: 20_000 })

  // Every core is a column filled to its share.
  const cores = page.getByRole("list", { name: "Cores" }).getByRole("meter")
  await expect(cores).toHaveCount(4)
  await expect(cores.first()).toHaveAttribute("aria-valuenow", "31")
  await expect(page.getByText("mean 23% · busiest cpu0 at 31%")).toBeVisible()
  // A column and the track under it are the processor's own hue, never grey.
  const hues = await cores.first().evaluate((column) => ({
    track: getComputedStyle(column).backgroundColor,
    fill: getComputedStyle(column.firstElementChild!).backgroundColor,
    grey: getComputedStyle(document.documentElement).getPropertyValue("--meter-track"),
  }))
  expect(hues.fill).not.toBe("rgba(0, 0, 0, 0)")
  expect(hues.track).not.toBe("rgba(0, 0, 0, 0)")
  expect(hues.track).not.toBe(hues.grey)

  // Memory is said in words, available first: what programs hold, then the
  // cache, then swap, each a reading line of one height. No bar.
  const memory = page.getByRole("group", { name: "Memory by what holds it" })
  const lines = memory.locator("[data-slot=reading-line]")
  await expect(lines).toHaveCount(4)
  await expect(lines.nth(0)).toContainText("Available")
  await expect(lines.nth(0)).toContainText("Includes reclaimable cache")
  await expect(lines.nth(0)).toContainText("6.5 GB")
  await expect(lines.nth(1)).toContainText("Programs")
  await expect(lines.nth(1)).toContainText("9.0 GB")
  await expect(lines.nth(2)).toContainText("Cache")
  await expect(lines.nth(2)).toContainText("4.5 GB")
  await expect(lines.nth(2)).toContainText("of memory, reclaimable")
  await expect(lines.nth(3)).toContainText("Swap")
  await expect(lines.nth(3)).toContainText("102.4 MB of 2 GB")
  const heights = await lines.evaluateAll((all) =>
    all.map((line) => line.getBoundingClientRect().height),
  )
  expect(new Set(heights).size).toBe(1)
  await expect(memory.locator("[role=img]")).toHaveCount(0)

  // The five tiles that stood under the readings went to the charts they
  // explain: the stalls to Pressure, the processes to Load, sockets and open
  // files to Sockets, the disks to Filesystems.
  const panel = (title: string) =>
    page.locator("[data-slot=panel]", { has: page.getByRole("heading", { name: title }) })
  const head = (title: string) => panel(title).locator("[data-slot=panel-header]")
  await expect(head("Pressure").getByText("2.4%", { exact: true })).toBeVisible()
  await expect(head("Load average").getByText("184", { exact: true })).toBeVisible()
  await expect(head("Sockets").getByText("4,640", { exact: true })).toBeVisible()
  const disks = panel("Filesystems").getByRole("list", { name: "Filesystems" })
  await expect(disks.locator(":scope > li")).toHaveCount(2)
  await expect(disks.getByRole("button", { name: "scan" })).toHaveCount(2)

  // A scan that ran out of time answers with what it counted, and says which
  // figures are floors.
  await page.route("**/api/v1/system/disk-usage?*", (route) =>
    route.fulfill({
      json: [
        {
          name: "home",
          path: "/home",
          size: 4 * 1024 ** 3,
          isDir: true,
          entries: 900,
          partial: true,
        },
        { name: "var", path: "/var", size: 2 * 1024 ** 3, isDir: true, entries: 300 },
      ],
    }),
  )
  await disks.getByRole("button", { name: "scan" }).first().click()
  await expect(disks.getByText("at least 4.0 GB", { exact: true })).toBeVisible()
  await expect(disks.getByText("2.0 GB", { exact: true })).toBeVisible()

  // A sensor whose driver names the processor's maker carries its mark.
  await expect(
    panel("Temperatures").locator("li", { hasText: "k10temp_Tctl" }).locator("img[src$='amd.svg']"),
  ).toBeVisible()

  // An interface's row says its in and out in words, with no bar that grows
  // from row to row down the list (HST-22).
  const iface = panel("Interfaces").getByRole("listitem").filter({ hasText: "2.3 MB/s" }).first()
  await expect(iface).toContainText("420.0 KB/s")
  await expect(panel("Interfaces").getByRole("img", { name: /in, .* out$/ })).toHaveCount(0)

  // The lower panel puts the available figure and its explanation in a
  // narrow column beside the live chart at these two desktop widths.
  for (const width of [1280, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    const available = lines.first()
    await available.scrollIntoViewIfNeeded()
    await expectTextFits(available.getByText("6.5 GB", { exact: true }))
    await expectTextFits(available.getByText("Includes reclaimable cache", { exact: true }))
  }
})

test("an incident is the signals that came together, and pins or zooms the charts", async ({
  page,
}) => {
  // Two cold loads of the page, one of them a zoomed link.
  test.setTimeout(60_000)
  await page.goto("/metrics")
  const panel = page.locator("[data-slot=panel]", {
    has: page.getByRole("heading", { name: "Notable moments" }),
  })
  const incidents = panel.getByRole("list", { name: "Incidents" }).locator(":scope > li")

  // The failed deploy and the spike it caused are one incident, led by the
  // deploy, rather than five rows stamped with the same minute.
  await expect(incidents).toHaveCount(1, { timeout: 20_000 })
  await expect(panel.getByText("1 incident · 5 signals")).toBeVisible()
  const incident = panel.getByRole("button", { name: /api deploy failed/ })
  for (const signal of ["CPU 97%", "load 5.20", "disk 45 ms"]) {
    await expect(incidents.first().getByText(signal, { exact: true })).toBeVisible()
  }

  // Pressing it pins its moment on every chart and leaves the window alone.
  await incident.click()
  await expect(incident).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByRole("link", { name: "Logs around this moment" })).toBeVisible()
  await expect(page).not.toHaveURL(/[?&]from=/)
  await incident.click()
  await expect(incident).toHaveAttribute("aria-pressed", "false")
  await expect(page.getByRole("link", { name: "Logs around this moment" })).toHaveCount(0)

  // Zooming is the row's own verb, and the moment stays pinned through it.
  await panel.getByRole("button", { name: "Zoom the charts to this incident" }).click()
  await expect(page).toHaveURL(/[?&]from=\d+&to=\d+/)
  await expect(page.getByText(/^\d+[smhd] window$/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Copy link to this window" })).toBeVisible()
  const resources = page.locator("[data-slot=panel-header]", {
    has: page.getByRole("heading", { name: "Resources" }),
  })
  await expect(resources.locator("[data-slot=panel-count]")).toContainText(/\d.*→.*\d/)
  await expect(page.getByRole("link", { name: "Logs around this moment" })).toBeVisible()
  await expect(incident).toHaveAttribute("aria-pressed", "true")

  // Opening the link lands on the same span rather than the named range.
  const url = page.url()
  await page.goto(url)
  await expect(page.getByText(/^\d+[smhd] window$/)).toBeVisible()

  await page.getByRole("button", { name: "Zoom out" }).click()
  await expect(page).not.toHaveURL(/from=/)
})

test("the window exports as a spreadsheet", async ({ page }) => {
  await page.goto("/metrics")
  await expect(page.getByText("CPU 97%", { exact: true })).toBeVisible({ timeout: 20_000 })
  // The readings compare this window with the one before it.
  await expect(
    page.getByTestId("metrics-readings").locator("[data-slot=reading-line]", { hasText: "CPU" }),
  ).toContainText("+")

  const download = page.waitForEvent("download")
  await page.getByRole("button", { name: "Export CSV" }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/^atlas-metrics-1h-.*\.csv$/)
  const text = await (await file.createReadStream()).toArray().then((c) => c.join(""))
  expect(text.split("\n")[0]).toMatch(/^time,cpu,cpuPeak,/)
})

test("the interfaces are the real devices until everything is asked for", async ({ page }) => {
  await page.goto("/metrics")
  const panel = page.locator("[data-slot=panel]", {
    has: page.getByRole("heading", { name: "Interfaces" }),
  })
  await expect(panel.getByText("eth0", { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(panel.getByText("docker0", { exact: true })).toHaveCount(0)
  await expect(panel.getByText("veth4f14332", { exact: true })).toHaveCount(0)

  // The scope is the block's head, as Top processes keeps its order there.
  await panel
    .locator("[data-slot=panel-header]")
    .getByRole("radio", { name: "Everything 3" })
    .click()
  await expect(panel.getByText("docker0", { exact: true })).toBeVisible()
  await expect(panel.getByText("veth4f14332", { exact: true })).toBeVisible()
})

test("the live feed can be paused", async ({ page }) => {
  await page.goto("/metrics")
  await expect(page.getByRole("heading", { name: "Metrics" })).toHaveClass(/sr-only/)
  await expect(page.getByRole("button", { name: "Pause live feed" })).toHaveCount(0)

  await page.getByRole("radio", { name: "Live" }).click()
  await page.getByRole("button", { name: "Pause live feed" }).click()
  await expect(page.getByRole("button", { name: "Resume live feed" })).toBeVisible()

  // Picking a recorded range drops the pause with it.
  await page.getByRole("radio", { name: "1h" }).click()
  await expect(page.getByRole("button", { name: /live feed/ })).toHaveCount(0)
})

for (const width of [1280, 1720]) {
  test(`looks right at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 3400 })
    await page.goto("/metrics")
    await expect(page.getByText("CPU 97%", { exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(page.locator("[data-slot=plot-grid]").first()).toBeAttached({
      timeout: 20_000,
    })
    // The page never scrolls sideways.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    )
    expect(overflow).toBe(false)
    await page.screenshot({ path: `test-results/metrics-${width}.png`, fullPage: true })
  })
}

test.describe("touch process rankings", () => {
  test.use({ hasTouch: true })

  test("touch targets keep neighboring process links separate on Metrics", async ({ page }) => {
    await mockGpuHost(page)
    await page.goto("/metrics")
    for (const viewport of [
      { width: 1024, height: 768 },
      { width: 1366, height: 1024 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport)
      for (const title of ["Top processes", "On the GPU"]) {
        const panel = page.locator("[data-slot=panel]", {
          has: page.getByRole("heading", { name: title, exact: true }),
        })
        const ranks = panel.locator("[data-slot=rank-list]")
        const links = ranks.getByRole("link")
        await expect(links).toHaveCount(title === "Top processes" ? 8 : 2)
        await ranks.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
        await expectPressBoxes(links)
      }
      // The GPU card readings have no actions. Only their process links need more room.
      const cards = page.locator("[data-slot=panel]", {
        has: page.getByRole("heading", { name: "Cards", exact: true }),
      })
      await expect(cards.locator("[data-slot=rank-row]").first()).toHaveCSS("height", "32px")
    }
  })
})

test.describe("the Metrics controls on touch", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 720 } })

  test("enlarged text keeps the incident name and chart choices reachable", async ({ page }) => {
    await page.goto("/metrics")
    const incident = page.getByRole("button", { name: /api deploy failed/ })
    await expect(incident).toBeVisible({ timeout: 20_000 })
    // Once it is drawn: Chrome keeps a container query in rem as it was answered when the text
    // grows in the very frame that puts the container on the page. A reader's text size is there first.
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    await incident.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
    await expectTextFits(incident.getByText("api deploy failed", { exact: true }))
    await incident.tap()
    await expect(incident).toHaveAttribute("aria-pressed", "true")
    for (const name of ["Breakdown", "Everything 3"]) {
      const choice = page.getByRole("radio", { name, exact: true })
      await choice.tap()
      await expect(choice).toBeChecked()
    }
  })

  test("enlarged readings keep the busy share and the full disk detail", async ({ page }) => {
    await page.goto("/metrics")
    const readings = page.getByTestId("metrics-readings")
    const disk = readings.locator("[data-slot=reading-line]").filter({ hasText: "Disk I/O" })
    await expect(disk).toContainText("12% busy")
    await expect(readings.getByRole("meter")).toHaveCount(0)
    await expect(readings.locator("svg[role=img]")).toHaveCount(0)
    for (const scale of [150, 200]) {
      const large = await page.addStyleTag({ content: `html {font-size:${scale}% !important}` })
      await disk.scrollIntoViewIfNeeded()
      await expectTextFits(disk.getByText(/12% busy/))
      await expectTextFits(disk.getByText(/reads · .*writes/))
      const cores = readings.getByRole("img", { name: /4 cores/ })
      await cores.scrollIntoViewIfNeeded()
      await expectTextFits(cores)
      await large.evaluate((style) => {
        style.parentNode?.removeChild(style)
      })
    }
  })

  test("a firing count, export and the full machine details stay in reach", async ({ page }) => {
    await page.route("**/api/v1/system/alerts", (route) =>
      route.fulfill({
        json: { subjects: Array.from({ length: 12 }, () => ({ state: "firing" })) },
      }),
    )
    await page.goto("/metrics")
    const line = page.getByRole("region", { name: "About this machine" })
    const name = line.getByRole("button", { name: host.cpuModel })
    const alerts = line.getByRole("link", { name: "Alerts, 12 firing" })
    const csv = line.getByRole("button", { name: "Export CSV" })
    const resources = page.getByRole("heading", { name: "Resources" })
    const range = page.getByRole("radiogroup", { name: "Chart time range" })
    await expect(csv).toBeEnabled()
    await expect(alerts.getByText("12", { exact: true })).toBeVisible()
    await expectPressBoxes(name.or(alerts).or(csv))
    await expect(name).toHaveCSS("text-decoration-line", "none")
    const centres = await name
      .or(alerts)
      .or(csv)
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const box = node.getBoundingClientRect()
          return box.top + box.height / 2
        }),
      )
    expect(Math.max(...centres) - Math.min(...centres)).toBeLessThanOrEqual(1)
    await expect(page.getByText("Last hour", { exact: true })).toHaveCount(0)
    await expect(range.getByRole("radio")).toHaveCount(5)
    await expectPressBoxes(range.getByRole("radio"))
    const track = (await range.boundingBox())!
    const header = (await line.boundingBox())!
    expect(Math.abs(track.x - header.x)).toBeLessThan(1)
    expect(Math.abs(track.width - header.width)).toBeLessThan(1)

    await name.tap()
    const details = page.getByRole("dialog", { name: "Machine details" })
    await expect(details).toContainText(host.cpuModel)
    await expect(details).toContainText("16 GB memory")
    await expect(details).toContainText("sampled every 15s, kept 7d")
    await page.keyboard.press("Escape")
    await expect(details).toBeHidden()
    // The fading dialog can still cover Live until it hands focus back.
    await expect(name).toBeFocused()
    await range.getByRole("radio", { name: "Live", exact: true }).tap()
    const span = page.getByText("Last 5 minutes", { exact: true })
    await expect(span).toBeVisible()
    const caption = (await span.boundingBox())!
    const title = (await resources.boundingBox())!
    expect(Math.abs(caption.y + caption.height / 2 - title.y - title.height / 2)).toBeLessThan(4)
    const pause = page.getByRole("button", { name: "Pause live feed" })
    await expectPressBoxes(pause)
    await pause.tap()
    await expect(page.getByRole("button", { name: "Resume live feed" })).toBeInViewport()
    await expect(page.getByRole("radio", { name: "7d" })).toBeInViewport({ ratio: 1 })
  })
})

test("the controls stay reachable beside the machine facts on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/metrics")
  await expect(page.getByText("AMD EPYC 7B13")).toBeVisible()
  await expect(page.getByRole("button", { name: "Export CSV" })).toBeVisible()
  await expect(page.getByRole("radio", { name: "1h" })).toBeVisible()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    ),
  ).toBe(false)
  await page.screenshot({ path: "test-results/metrics-phone.png", fullPage: true })

  const name = page.getByRole("button", { name: host.cpuModel })
  await name.press("Enter")
  const details = page.getByRole("dialog", { name: "Machine details" })
  await expect(details).toContainText("sampled every 15s, kept 7d")
  await page.keyboard.press("Escape")
  await expect(details).toBeHidden()
  await expect(name).toBeFocused()
})

test("workspace: a pinned moment has readings, adjacent samples and a precise log handoff", async ({
  page,
}, testInfo) => {
  await page.goto("/metrics")
  const chart = page.getByRole("group", { name: /chart\. Click or press Enter/ }).first()
  await expect(chart.locator("[data-slot=metric-plot] svg")).toBeVisible({ timeout: 20_000 })
  await chart.focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("status", { name: "" }).filter({ hasText: "Pinned" })).toBeVisible()
  await expect(chart.locator("[data-pinned-reading]")).toBeVisible()
  if (recordWorkspace) {
    // Fixed wait: paces the workspace recording for whoever watches it.
    await page.waitForTimeout(700)
    await page.screenshot({ path: testInfo.outputPath("metrics-pinned.png") })
  }
  const initial = await page
    .getByRole("link", { name: "Logs around this moment" })
    .getAttribute("href")
  await page.keyboard.press("ArrowLeft")
  const previous = await page
    .getByRole("link", { name: "Logs around this moment" })
    .getAttribute("href")
  expect(previous).not.toEqual(initial)
  // Fixed wait: paces the workspace recording for whoever watches it.
  if (recordWorkspace) await page.waitForTimeout(700)
  const question = new URL(previous!, "http://localhost").searchParams
  expect(question.get("source")).toBe("journal:")
  expect(Date.parse(question.get("until")!) - Date.parse(question.get("since")!)).toBe(120000)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("link", { name: "Logs around this moment" })).toHaveCount(0)
  const bounds = (await chart.boundingBox())!
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.up()
  await expect(page.getByRole("link", { name: "Logs around this moment" })).toBeVisible()
  await page.mouse.move(0, 0)
  await expect(page.getByRole("link", { name: "Logs around this moment" })).toBeVisible()
  // Fixed wait: paces the workspace recording for whoever watches it.
  if (recordWorkspace) await page.waitForTimeout(700)
  await page.getByRole("button", { name: "Release moment" }).click()
  await expect(page.getByRole("link", { name: "Logs around this moment" })).toHaveCount(0)
})

test("connections are charted by how they fared", async ({ page }) => {
  await page.goto("/metrics")
  await expect(page.getByText("CPU 97%", { exact: true })).toBeVisible({ timeout: 20_000 })
  const panel = (title: string) =>
    page.locator("[data-slot=panel]", { has: page.getByRole("heading", { name: title }) })
  // Below the first screen, where a plot is drawn once the reader is near it.
  await panel("Resent segments").scrollIntoViewIfNeeded()
  for (const title of ["Resent segments", "Connection RTT", "Failed connections"]) {
    await expect(panel(title).locator("[data-slot=metric-plot] svg").first()).toBeVisible()
  }
  const reading = panel("Resent segments").locator("[data-slot=panel-header]")
  await expect(reading).toContainText("0.25%")
  await expect(reading).toContainText("38 ms")
})

/** The pane the dashboard scrolls: the page's own, not the window. */
const pane = (page: Page) => page.locator("[data-slot=page]").locator("xpath=..")

for (const size of [
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
]) {
  test(`a chart is drawn when the reader comes near it, in a frame that was already there, at ${size.width}`, async ({
    page,
  }) => {
    await page.setViewportSize(size)
    await page.goto("/metrics")
    await expect(page.getByText("CPU 97%", { exact: true })).toBeVisible({ timeout: 20_000 })
    await risen(page)

    // Every chart's frame is in the page from the start; the plots are not.
    const frames = page.locator("[data-slot=metric-chart]")
    const plots = page.locator("[data-slot=metric-chart] [data-slot=metric-plot]")
    const total = await frames.count()
    expect(total).toBeGreaterThanOrEqual(10)
    // The first is on the first screen at a laptop's width, a scroll away on a phone.
    await frames.first().scrollIntoViewIfNeeded()
    await expect(frames.first().locator("[data-slot=metric-plot] svg")).toBeVisible()
    const last = frames.last()
    await expect(last.locator("[data-slot=metric-plot]")).toHaveCount(0)
    expect(await plots.count(), "plots drawn on arrival").toBeLessThan(total)

    // Coming near draws it where its frame stood: the frame keeps its place
    // and its height, and the page under it grows by nothing.
    const tall = () => pane(page).evaluate((el) => el.scrollHeight)
    const place = () =>
      last.evaluate((el) => {
        const sheet = el.closest("[data-slot=page]")!.getBoundingClientRect()
        const box = el.getBoundingClientRect()
        return {
          top: Math.round(box.top - sheet.top),
          left: Math.round(box.left - sheet.left),
          height: Math.round(box.height),
        }
      })
    const before = { place: await place(), tall: await tall() }
    await last.scrollIntoViewIfNeeded()
    await expect(last.locator("[data-slot=metric-plot] svg")).toBeVisible()
    expect(await place()).toEqual(before.place)
    expect(await tall()).toBe(before.tall)

    // One that is left stays drawn: going back up takes nothing away.
    const drawn = await plots.count()
    await frames.first().scrollIntoViewIfNeeded()
    await expect(last.locator("[data-slot=metric-plot]")).toHaveCount(1)
    expect(await plots.count()).toBeGreaterThanOrEqual(drawn)
  })
}

test("a share is a filesystem of its own, with nothing to scan", async ({ page }) => {
  await page.routeWebSocket("**/api/v1/system/stream**", (socket) => {
    socket.send(JSON.stringify({ type: "host", data: host }))
    socket.send(
      JSON.stringify({
        type: "metrics",
        data: { ...snapshot, mounts: [...snapshot.mounts, storageBox] },
      }),
    )
  })
  await page.goto("/metrics")
  const disks = page.getByRole("list", { name: "Filesystems" }).locator(":scope > li")
  await expect(disks).toHaveCount(3)
  const box = disks.filter({ hasText: "/mnt/storagebox" })
  await expect(box).toContainText("5.0 TB free")
  await expect(box).toContainText("0% of 5.0 TB · storagebox:media")
  await expect(box).not.toContainText("read")
  // A scan reads the whole of it, which here is over the network.
  await expect(box.getByRole("button")).toHaveCount(0)
  await expect(disks.getByRole("button", { name: "scan" })).toHaveCount(2)
})

test("a live figure in a chart's head does not redraw the chart under it", async ({ page }) => {
  let push: (data: unknown) => void = () => {}
  await page.routeWebSocket("**/api/v1/system/stream**", (socket) => {
    socket.send(JSON.stringify({ type: "host", data: host }))
    socket.send(JSON.stringify({ type: "metrics", data: snapshot }))
    push = (data) => socket.send(JSON.stringify({ type: "metrics", data }))
  })
  await page.setViewportSize({ width: 1280, height: 2400 })
  await page.goto("/metrics")
  const sockets = page.locator("[data-slot=panel]", {
    has: page.getByRole("heading", { name: "Sockets" }),
  })
  await expect(sockets.locator("[data-slot=metric-plot] svg")).toBeVisible({ timeout: 20_000 })
  const head = sockets.locator("[data-slot=panel-header]")
  await expect(head.getByText("312", { exact: true })).toBeVisible()

  // A plot writes some sixty times on its way to an axis each time it is
  // drawn, so a count of times written is a count of plots redrawn. The window
  // on screen is the recorded hour: a frame of the socket changes the heads
  // and no row.
  await page.evaluate(() => {
    const w = window as unknown as { written: number }
    w.written = 0
    const face = Intl.DateTimeFormat.prototype
    const { get } = Object.getOwnPropertyDescriptor(face, "format")!
    Object.defineProperty(face, "format", {
      get() {
        w.written++
        return get!.call(this)
      },
    })
  })
  const written = () => page.evaluate(() => (window as unknown as { written: number }).written)
  push({ ...snapshot, sockets: { ...snapshot.sockets, tcpInUse: 313 } })
  await expect(head.getByText("313", { exact: true })).toBeVisible()
  expect(await written()).toBeLessThan(20)
  // And a window that did change is counted.
  await page.getByRole("radio", { name: "6h", exact: true }).click()
  await expect.poll(written).toBeGreaterThan(200)
})

/*
 * Graphics. Most servers have no GPU, and the page there is exactly what it
 * was: no section, no tile, no request for a record that cannot exist. With
 * two cards it has a sixth reading and a section in the shape of the
 * processor's: utilisation, memory and temperature over the window, one line
 * per card, the cards by name and the processes on them by memory.
 */
test("a server without a GPU has no Graphics anywhere and asks for none", async ({ page }) => {
  const asked: string[] = []
  page.on("request", (req) => {
    if (req.url().includes("/metrics/gpus")) asked.push(req.url())
  })
  await page.goto("/metrics")
  await expect(page.getByText("CPU 97%", { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(page.locator("[data-slot=plot-grid]").first()).toBeAttached({ timeout: 20_000 })
  await expect(
    page.getByTestId("metrics-readings").locator("[data-slot=reading-line]"),
  ).toHaveCount(5)
  await expect(page.getByRole("heading", { name: "Graphics" })).toHaveCount(0)
  await expect(page.getByTestId("graphics")).toHaveCount(0)
  await expect(page.getByText(/\bGPU\b/)).toHaveCount(0)
  expect(asked).toEqual([])

  const download = page.waitForEvent("download")
  await page.getByRole("button", { name: "Export CSV" }).click()
  const text = await (await (await download).createReadStream()).toArray().then((c) => c.join(""))
  expect(text.split("\n")[0]).not.toContain("gpu")
})

test("two GPUs are a reading and a section of their own", async ({ page }) => {
  await mockGpuHost(page)
  await page.goto("/metrics")
  await expect(page.getByText("CPU 97%", { exact: true })).toBeVisible({ timeout: 20_000 })

  // Six readings, as three rows of two lines.
  const tiles = page.getByTestId("metrics-readings").locator("[data-slot=reading-line]")
  await expect(tiles).toHaveCount(6)
  const tile = tiles.filter({ hasText: "GPU" })
  await expect(tile).toContainText("64%")
  await expect(tile).toContainText("2 GPUs")
  await expect(tile.getByRole("meter", { name: "GPU" })).toHaveAttribute("aria-valuenow", "64")
  await expect(tile.locator("svg[role=img]")).toHaveCount(0)

  const section = page.getByTestId("graphics")
  await expect(page.getByRole("heading", { name: "Graphics" })).toBeVisible()
  await expect(section.getByRole("heading", { name: "GPU utilisation" })).toBeVisible()
  await expect(section.getByRole("heading", { name: "GPU memory" })).toBeVisible()
  await expect(section.getByRole("heading", { name: "GPU temperature" })).toBeVisible()
  // One line per card on each chart, the two cards of one model numbered.
  await expect(section.getByText("NVIDIA A10 1").first()).toBeVisible()
  await expect(section.getByText("NVIDIA A10 2").first()).toBeVisible()

  // The cards by name and address, with their power.
  const cards = page.locator("[data-slot=panel]", {
    has: page.getByRole("heading", { name: "Cards" }),
  })
  await expect(cards.locator("[data-slot=rank-row]")).toHaveCount(2)
  await expect(cards.locator("[data-slot=rank-row]").first()).toContainText("0000:17:00.0")
  await expect(cards.locator("[data-slot=rank-value]").first()).toHaveText("118 of 150 W")

  // The processes on them, largest first, one row each however many cards it
  // is on, and each the way to its page. Every row is one height.
  const onGpu = page.locator("[data-slot=panel]", {
    has: page.getByRole("heading", { name: "On the GPU" }),
  })
  const ranked = onGpu.locator("[data-slot=rank-row]")
  await expect(ranked).toHaveCount(2)
  await expect(ranked.first()).toContainText("python3")
  await expect(ranked.first().locator("[data-slot=rank-value]")).toHaveText("9.8 GB")
  await expect(ranked.first().getByRole("link", { name: "Open python3" })).toHaveAttribute(
    "href",
    "/processes/2841",
  )
  const heights = await ranked.evaluateAll((rows) =>
    rows.map((r) => Math.round(r.getBoundingClientRect().height)),
  )
  expect(new Set(heights).size).toBe(1)

  // The export carries each card beside the host's figures.
  const download = page.waitForEvent("download")
  await page.getByRole("button", { name: "Export CSV" }).click()
  const text = await (await (await download).createReadStream()).toArray().then((c) => c.join(""))
  const header = text.split("\n")[0]
  expect(header).toContain("gpu NVIDIA A10 1 busy %")
  expect(header).toContain("gpu NVIDIA A10 2 temperature C")
  const first = text.split("\n")[1].split(",")
  const col = header.split(",").indexOf("gpu NVIDIA A10 1 busy %")
  expect(first[col]).not.toBe("")

  // Nothing draws a frame and nothing scrolls sideways.
  expect(await framedBlocks(page), "a framed block").toEqual([])
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  )
  expect(overflow).toBe(false)
})

test("a card whose driver reads nothing is named and draws no empty chart", async ({ page }) => {
  const intel = {
    ...gpus[0],
    id: "0000:00:02.0",
    name: "Alder Lake-S GT1 [UHD Graphics 730]",
    vendor: "intel",
    driver: "i915",
    pciAddress: "0000:00:02.0",
    utilizationPercent: null,
    memoryUsed: null,
    memoryTotal: null,
    tempC: null,
    powerW: null,
    powerLimitW: null,
  }
  await page.routeWebSocket("**/api/v1/system/stream**", (socket) => {
    socket.send(JSON.stringify({ type: "host", data: host }))
    socket.send(JSON.stringify({ type: "metrics", data: { ...snapshot, gpus: [intel] } }))
  })
  await page.goto("/metrics")
  const section = page.getByTestId("graphics")
  await expect(section).toBeVisible({ timeout: 20_000 })
  await expect(section.locator("[data-slot=rank-row]")).toHaveText(/UHD Graphics 730.*not measured/)
  await expect(
    section.getByRole("heading", { name: /GPU (utilisation|memory|temperature)/ }),
  ).toHaveCount(0)
  // No figure and no driver that gives one: no line reading "not measured"
  // for as long as the server runs, and the run keeps its five.
  const readings = page.getByTestId("metrics-readings").locator("[data-slot=reading-line]")
  await expect(readings.filter({ hasText: "Memory" })).toBeVisible()
  await expect(readings.filter({ hasText: "GPU" })).toHaveCount(0)
})

// GPU memory is memory the process holds, so the Memory line reads it rather
// than a sixth line: the five chart hues key the five readings apart, Network
// among them, and a sixth could only repeat one.
test("a process holding GPU memory reads it on its page", async ({ page }) => {
  await mockGpuHost(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/processes/2841")
  const tiles = page.getByTestId("process-readings").locator("[data-slot=reading-line]")
  const memory = tiles.filter({ hasText: "Memory" })
  await expect(memory).toContainText("9.8 GB on the GPU", { timeout: 20_000 })
  await expect(memory).toContainText("412.0 MB swapped")
  await expect(tiles.filter({ hasText: "Network" })).toBeVisible()
  await expect(tiles).toHaveCount(5)
  const keys = await tiles.evaluateAll((all) =>
    all.map((tile) => {
      // Each line's mark is drawn on its measure's hue, or its tone once past a line.
      const mark = tile.querySelector<SVGElement>("svg")
      return mark ? getComputedStyle(mark).color : null
    }),
  )
  expect(keys).not.toContain(null)
  expect(new Set(keys).size).toBe(5)
  await page.screenshot({ path: "test-results/process-gpu-memory.png" })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(memory).toContainText("9.8 GB on the GPU")
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  )
  expect(overflow).toBe(false)
  await page.screenshot({ path: "test-results/process-gpu-memory-phone.png" })
})

for (const [name, width, height] of [
  ["desk", 1440, 900],
  ["phone", 390, 844],
] as const) {
  test(`graphics looks right on a ${name}`, async ({ page }) => {
    await mockGpuHost(page)
    await page.setViewportSize({ width, height })
    await page.goto("/metrics")
    await expect(page.getByTestId("graphics")).toBeVisible({ timeout: 20_000 })
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    )
    expect(overflow).toBe(false)
    await page.screenshot({ path: `test-results/metrics-gpu-${name}.png` })
    await page.getByRole("heading", { name: "Graphics" }).scrollIntoViewIfNeeded()
    // A chart draws once it is on screen.
    await expect(
      page.getByTestId("graphics").locator("[data-slot=plot-grid]").first(),
    ).toBeAttached({
      timeout: 20_000,
    })
    await page.screenshot({ path: `test-results/metrics-gpu-${name}-section.png`, fullPage: false })
    await page
      .getByTestId("graphics")
      .screenshot({ path: `test-results/metrics-gpu-${name}-whole.png` })
  })
}

/** The recorder's workloads, as `GET /system/metrics/workloads` and `/at` answer. */
const WORKLOADS = [
  { key: "pm2:api", manager: "pm2", name: "api", count: 4, cpu: 61.3, memory: 1073741824 },
  {
    key: "container:c13e58c8f7b4",
    manager: "container",
    name: "c13e58c8f7b4",
    label: "postgres",
    count: 18,
    cpu: 9.1,
    memory: 2147483648,
  },
]

async function mockWorkloads(page: Page) {
  await page.route(/\/api\/v1\/system\/metrics\/workloads\?/, (route) => {
    const url = new URL(route.request().url())
    const by = url.searchParams.get("by") === "memory" ? "memory" : "cpu"
    const ranked = [...WORKLOADS].sort((a, b) => b[by] - a[by])
    const ts = new Date().toISOString()
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        from: ts,
        to: ts,
        stepSeconds: 1800,
        sampleIntervalSeconds: 60,
        retentionSeconds: 604800,
        earliest: ts,
        recording: true,
        by,
        workloads: [
          ...ranked.map((w) => ({
            ...w,
            mean: w[by] / 2,
            peak: w[by],
            points: [{ ts, value: w[by] / 2, peak: w[by] }],
          })),
          {
            key: "other:",
            manager: "other",
            name: "Everything else",
            other: true,
            mean: 3,
            peak: 4,
            points: [{ ts, value: 3, peak: 4 }],
          },
        ],
      }),
    })
  })
  await page.route(/\/api\/v1\/system\/metrics\/workloads\/at\?/, (route) => {
    const url = new URL(route.request().url())
    const instants = (url.searchParams.get("at") ?? "").split(",").filter(Boolean)
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        recording: true,
        sampleIntervalSeconds: 60,
        by: url.searchParams.get("by") ?? "cpu",
        moments: instants.map((at) => ({
          at: new Date(Number(at) * 1000).toISOString(),
          ts: new Date(Number(at) * 1000 - 20_000).toISOString(),
          workloads: [
            ...WORKLOADS.map((w) => ({
              ...w,
              cpuPercent: w.cpu,
              diskRate: 0,
              netRx: null,
              netTx: null,
            })),
            {
              key: "other:",
              manager: "other",
              name: "Everything else",
              other: true,
              count: 90,
              cpuPercent: 99,
              memory: 1,
              diskRate: 0,
              netRx: null,
              netTx: null,
            },
          ],
        })),
      }),
    })
  })
}

// A moment's next question is "busy doing what?": the recorder answers it,
// never with everything else, however heavy the rest was.
test("each notable moment names the workload heaviest in it", async ({ page }) => {
  await mockWorkloads(page)
  await page.goto("/metrics")
  const panel = page.locator("[data-slot=panel]", {
    has: page.getByRole("heading", { name: "Notable moments" }),
  })
  await expect(panel.getByText("api heaviest")).toBeVisible({ timeout: 20_000 })
  await expect(panel.getByText("Everything else heaviest")).toHaveCount(0)
})

// Top processes answers for what is on screen: the window's heaviest
// workloads, then the pinned moment's, and the present only on Live.
test("top processes answers for the window and for a pinned moment", async ({ page }) => {
  await mockWorkloads(page)
  await page.goto("/metrics")
  const block = page.locator("[data-slot=panel]", {
    has: page.getByRole("heading", { name: "Top processes" }),
  })
  const ranked = block.locator("[data-slot=rank-row]")
  await expect(block.getByText("over the window")).toBeVisible({ timeout: 20_000 })
  await expect(ranked).toHaveCount(2)
  await expect(ranked.first()).toContainText("api")
  await expect(ranked.first().getByRole("link")).toHaveAttribute("href", "/processes")
  await block.getByRole("radio", { name: "Memory" }).click()
  await expect(ranked.first()).toContainText("postgres")

  const incident = page.getByRole("button", { name: /api deploy failed/ })
  await incident.click()
  await expect(block.getByText(/^at \d/)).toBeVisible()
  await expect(ranked.first().getByRole("link")).toHaveAttribute("href", /^\/processes\?at=\d+$/)
  await incident.click()
  await expect(block.getByText("over the window")).toBeVisible()
})

test("top processes says when the record could not be read, and asks again", async ({ page }) => {
  // The record failing is not "nothing recorded": the panel names the read
  // that failed rather than falling back to now, and a press asks again.
  let fail = true
  await mockWorkloads(page)
  // Registered after the mock, so it is asked first and falls back to it.
  await page.route(/\/api\/v1\/system\/metrics\/workloads\?/, (route) =>
    fail ? route.fulfill({ status: 500, body: "{}" }) : route.fallback(),
  )
  await page.goto("/metrics")
  const block = page.locator("[data-slot=panel]", {
    has: page.getByRole("heading", { name: "Top processes" }),
  })
  await expect(block.getByText("The recorded workloads could not be read.")).toBeVisible({
    timeout: 20_000,
  })
  await expect(block.getByText("The process table could not be read.")).toHaveCount(0)
  fail = false
  await block.getByRole("button", { name: "Try again" }).click()
  await expect(block.locator("[data-slot=rank-row]").first()).toContainText("api")
})
