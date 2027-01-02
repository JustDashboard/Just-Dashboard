import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { DOCKER_CONTAINERS, DOCKER_DISK, DOCKER_STACKS, dockerStats } from "./docker-fixture"
import { ENGINE_EVENTS, mockDockerEngine } from "./docker-engine-fixture"
import { CLEANUP } from "./docker-images-fixture"
import { nextRound } from "./instant-fixture"
import { risen } from "./risen"
import { expectTextFits } from "./text-fit"

/**
 * The Docker overview: the engine's identity line with its verdict, then the
 * containers worth naming beside what happened to them lately, then the
 * compose projects beside the disk or the cleanup. Four lists, no band and no
 * picture: the operator found the band of bars and the engine drawn as a
 * picture too much for this page (30 Nov 2026).
 *
 * The host behind it has two things wrong — the shop's worker was killed for
 * memory and Uptime Kuma is failing its health check — and one container
 * stopped by hand, which is not a problem and must not read as one.
 */

const id = (name: string) => DOCKER_CONTAINERS.find((c) => c.name === name)!.id

const cards = (page: Page) =>
  page.getByRole("list", { name: "Containers" }).locator("[data-slot=choice-row]")
const card = (page: Page, name: string) =>
  cards(page).filter({ has: page.getByRole("link", { name: `Open ${name}`, exact: true }) })
const activity = (page: Page) => page.getByRole("list", { name: "Recent changes" })
const names = (page: Page) =>
  cards(page)
    .getByRole("link")
    .evaluateAll((all) => all.map((link) => link.getAttribute("aria-label")))

/** A press that leaves the page loads the next route's code first. */
const NAVIGATION = { timeout: 15_000 }

const MB = 1024 * 1024
const GB = 1024 * MB

const head = (page: Page, name: string) =>
  page.getByRole("region", { name }).locator("[data-slot=panel-count]")
/** The Containers head's figures as drawn: a screen reader hears one sentence instead. */
const drawnFigures = (page: Page) => head(page, "Containers").locator("[data-head-figures]")

/**
 * How far a compose card's stack of logos runs past its own box (the 36px or
 * 76px `w-9`), measuring the stack drawn at this width: the row holds the
 * phone's and the wider one, and the phone's comes first, hidden from `sm`.
 */
const logoSpill = (row: ReturnType<Page["locator"]>) =>
  row.evaluate((card) => {
    const stack = [...card.querySelectorAll("[aria-hidden=true]")].find(
      (el) => el.getClientRects().length > 0,
    )
    if (!stack) return Infinity
    const box = stack.closest("span.w-9")!.getBoundingClientRect()
    const ends = [stack, ...stack.querySelectorAll("*")]
      .filter((el) => el.getClientRects().length > 0)
      .map((el) => el.getBoundingClientRect().right)
    return Math.max(...ends) - box.right
  })

/**
 * The order once the first readings have landed: the list arrives before the
 * socket's stats, and a read in between is the names' order.
 */
const settledNames = async (page: Page) => {
  await expect(head(page, "Containers")).toContainText("cores")
  return names(page)
}

/**
 * The containers feed's beat: these frames again every two seconds, as the
 * backend's feed sends, until the returned function stops it. The overview
 * reads a feed silent for three beats as stopped, so a socket a spec answers
 * by hand beats too, and a spec that drops it stops the beat first.
 */
function beat(ws: WebSocketRoute, frames: () => object[]) {
  const timer = setInterval(() => {
    try {
      for (const frame of frames()) ws.send(JSON.stringify(frame))
    } catch {
      clearInterval(timer)
    }
  }, 2_000)
  ws.onClose(() => clearInterval(timer))
  return () => clearInterval(timer)
}

/**
 * Holds every read the overview's lists wait on (the containers, the projects,
 * the events, and both sockets) until the returned function is called, so a
 * reload can be measured waiting and landed.
 */
async function holdLists(page: Page, host: { containers: object[]; events: object[] }) {
  let land!: () => void
  const held = new Promise<void>((resolve) => (land = resolve))
  for (const path of [
    /\/api\/v1\/docker\/containers\/$/,
    /\/api\/v1\/docker\/stacks\/$/,
    /\/api\/v1\/docker\/events(\?|$)/,
  ]) {
    await page.route(path, async (route) => {
      await held
      await route.fallback()
    })
  }
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, async (socket) => {
    await held
    const frames = () => [
      { type: "containers", data: host.containers, ts: 0 },
      { type: "stats", data: dockerStats(), ts: 0 },
    ]
    for (const frame of frames()) socket.send(JSON.stringify(frame))
    beat(socket, frames)
  })
  await page.routeWebSocket(/\/api\/v1\/docker\/events\/stream/, async (socket) => {
    await held
    socket.send(JSON.stringify({ type: "events", data: host.events, ts: 0 }))
  })
  return land
}

/** Where the identity line, the first card (or its ghost) and the two lower heads stand. */
async function placeOf(page: Page) {
  const boxes = [
    page.locator("[data-slot='host-identity']"),
    page
      .getByRole("region", { name: "Containers" })
      .locator("[data-slot=choice-list-skeleton] > li, [data-slot=choice-row]")
      .first(),
    page.getByRole("heading", { name: "Activity" }),
    page.getByRole("heading", { name: /Compose projects/ }),
  ]
  const at = await Promise.all(boxes.map((l) => l.boundingBox()))
  return at.map((box) => [box!.x, box!.y, box!.height])
}

const READ_ONLY = {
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
}

/** Images worth a sweep: two gigabytes reclaimable, past the cleanup's gigabyte. */
const WORTH_A_SWEEP = { images: { ...DOCKER_DISK.images, reclaimable: 2 * GB } }

test("the overview shows containers while the engine diagnostic is pending", async ({ page }) => {
  await mockDockerEngine(page)
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/docker/ping", async (route) => {
    await gate
    return route.fallback()
  })
  await page.goto("/docker")
  await expect(cards(page).first().getByRole("link").first()).toBeVisible()
  await expect(cards(page)).toHaveCount(5)
  release()
  await expect(page.locator("[data-slot='host-identity']")).toContainText(
    "10 of 12 containers running",
  )
})

test("the overview opens on the engine and its verdict, with no tiles, band, picture or table", async ({
  page,
}) => {
  await mockDockerEngine(page)
  const reads: string[] = []
  page.on("request", (request) => reads.push(new URL(request.url()).pathname))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toHaveAttribute("data-layout", "project")
  await expect(identity).toContainText("Docker 29.2.0")
  await expect(identity.getByText("srv-1")).toBeVisible()
  await expect(identity.getByText("overlay2 on cgroup v2")).toBeVisible()
  await expect(identity.getByText("10 of 12 containers running")).toBeVisible()
  await expect(identity.getByText("3 of 4 projects up")).toBeVisible()
  await expect(identity.getByText("2 containers failing")).toBeVisible()
  await expect(identity.getByRole("link", { name: "Open Projects" })).toBeVisible()

  await expect(cards(page)).toHaveCount(5)
  await expect(page.locator("[data-slot='stat-tile']")).toHaveCount(0)
  await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)
  await expect(page.locator("[data-slot='bar-reading']")).toHaveCount(0)
  await expect(page.locator("[data-slot='wire-flow']")).toHaveCount(0)
  // The table of every container is the Containers page's, not a second copy here.
  await expect(page.getByRole("table")).toHaveCount(0)
  // The networks and the volumes are their own pages: the overview reads neither list.
  await expect(page.getByRole("list", { name: "Compose projects" })).toBeVisible()
  expect(reads.filter((path) => /\/api\/v1\/docker\/(networks|volumes)\//.test(path))).toEqual([])
})

// The Stacks list says Failing where a service is (crashed, killed for memory,
// failing its check); the overview's cards read the same word, first.
test("a compose project with a failing service reads Failing, as the Stacks list says it", async ({
  page,
}) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")
  const projects = page
    .getByRole("list", { name: "Compose projects" })
    .locator("[data-slot=choice-row]")
  const monitoring = projects.filter({ hasText: "monitoring" })
  await expect(monitoring.locator("[data-stack-state]")).toContainText("Failing")
  await expect(monitoring).not.toContainText("Degraded")
  await expect(projects.first().locator("[data-stack-state]")).toContainText("Failing")
})

// The operator, 30 Nov 2026: "remove the arrows on all of them … it's self
// explanatory that you can click it". The compose projects' cards too.
test("no card or row on the overview draws an arrow", async ({ page }) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")
  await expect(cards(page)).toHaveCount(5)
  await expect(activity(page).locator("[data-slot=row]")).toHaveCount(4)
  await expect(page.getByRole("list", { name: "Compose projects" })).toBeVisible()

  // A card's arrow stands after its readings, a row's at the end of its link.
  await expect(page.locator("[data-slot=choice-row] span.shrink-0 > svg")).toHaveCount(0)
  await expect(page.locator("[data-slot=row] a > svg")).toHaveCount(0)
})

test("the verdict opens the containers table narrowed to what is failing", async ({ page }) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")

  const failing = page.getByRole("button", { name: "2 containers failing" })
  await expect(failing).not.toHaveAttribute("aria-pressed")
  await failing.click()
  await expect(page).toHaveURL(/\/docker\/containers$/, NAVIGATION)
  await expect(page.getByRole("button", { name: /^Failing/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.locator("[role=row][data-workspace-item]")).toHaveCount(2)
})

test("the containers' head says what they hold together and leads to every container", async ({
  page,
}) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")

  const section = page.getByRole("region", { name: "Containers" })
  await expect(section.getByRole("heading")).toContainText("Containers")
  // Summed over the ten running, against the engine's eight cores and 16 GB,
  // which the half of a 1440px screen has room for on the head's line.
  await expect(drawnFigures(page)).toHaveText("0.93 of 8 cores · 2.6 GB of 16 GB", {
    useInnerText: true,
  })
  // Narrower, the machine's halves give way first, and then the processor.
  await page.setViewportSize({ width: 440, height: 900 })
  await expect(drawnFigures(page)).toHaveText("0.93 cores · 2.6 GB", { useInnerText: true })
  await page.setViewportSize({ width: 390, height: 900 })
  await expect(drawnFigures(page)).toHaveText("2.6 GB", { useInnerText: true })
  // A screen reader hears the whole of it at any width, once.
  await expect(drawnFigures(page)).toHaveAttribute("aria-hidden", "true")
  await expect(head(page, "Containers").locator(".sr-only")).toHaveText(
    "0.93 of 8 cores and 2.6 GB of 16 GB, summed over the running containers with a reading",
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await section.getByRole("link", { name: "All containers" }).click()
  await expect(page).toHaveURL(/\/docker\/containers$/, NAVIGATION)
  await expect(page.locator("[role=row][data-workspace-item]")).toHaveCount(12)
})

test("the containers lead with what is failing, then the busiest by memory, and open", async ({
  page,
}) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")

  await expect(cards(page)).toHaveCount(5)
  expect(await settledNames(page)).toEqual([
    "Open monitoring-uptime-kuma",
    "Open shop-worker",
    "Open monitoring-prometheus",
    "Open shop-db",
    "Open automation-n8n",
  ])
  // How each fell over, said once: the word, then only what it does not say.
  await expect(card(page, "monitoring-uptime-kuma")).toContainText("Unhealthy")
  await expect(card(page, "monitoring-uptime-kuma")).toContainText("for 6h")
  await expect(card(page, "monitoring-uptime-kuma")).not.toContainText("· unhealthy")
  await expect(card(page, "shop-worker")).toContainText("Out of memory")
  // Its exit in the words Activity says it in, read off the event log.
  await expect(card(page, "shop-worker")).toContainText(/\d+m ago/)
  // A name cut short can be read whole.
  await expect(
    card(page, "monitoring-uptime-kuma").getByTitle("monitoring-uptime-kuma"),
  ).toHaveCount(1)
  // Stopped by hand is not trouble, and five busier containers leave it out.
  await expect(card(page, "mailhog")).toHaveCount(0)

  const prometheus = card(page, "monitoring-prometheus")
  await expect(prometheus).toContainText("prom/prometheus:v3.1.0")
  await expect(prometheus).toContainText("Running")
  await expect(prometheus).toContainText("890.0 MB")
  await expect(prometheus).toContainText("0.23 cores")

  await prometheus.getByRole("link", { name: "Open monitoring-prometheus" }).click()
  await expect(page).toHaveURL(
    new RegExp(`/docker/containers/${id("monitoring-prometheus")}$`),
    NAVIGATION,
  )
})

test("the cards keep their order while the readings move", async ({ page }) => {
  // Hold the first reading until it is drawn. On a busy worker the next
  // frame can otherwise overtake it before the cards have an order to keep.
  await mockDockerEngine(page)
  let read!: (mb: number) => void
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "containers", data: DOCKER_CONTAINERS, ts: 0 }))
    read = (mb) => {
      const data = dockerStats(0, { "shop-db": [9.2, mb * MB] })
      ws.send(JSON.stringify({ type: "stats", data, ts: 0 }))
    }
    read(880)
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")
  await expect(cards(page)).toHaveCount(5)

  const shop = card(page, "shop-db")
  await expect(shop).toContainText("880.0 MB")
  const first = await settledNames(page)
  expect(first.slice(2, 4)).toEqual(["Open monitoring-prometheus", "Open shop-db"])
  // Cross Prometheus's 890 MB on every frame. A plain sort would swap the two.
  for (let at = 0; at < 12; at++) {
    const mb = at % 2 === 0 ? 896 : 880
    read(mb)
    await expect(shop).toContainText(`${mb}.0 MB`)
    expect(await names(page)).toEqual(first)
  }
})

test("the head says it when the readings stop arriving, and the dots stop breathing", async ({
  page,
}) => {
  await mockDockerEngine(page)
  let socket: WebSocketRoute | undefined
  let stopBeat = () => {}
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    // The first connection carries the list and a frame, on the feed's beat.
    // Every one after is accepted and closed a moment later without a frame,
    // as an endpoint that fails behind its upgrade does: the route opens it
    // once this returns, and a socket closed in here would never have opened.
    if (socket) {
      setTimeout(() => void ws.close(), 300)
      return
    }
    socket = ws
    const frames = () => [
      { type: "containers", data: DOCKER_CONTAINERS, ts: 0 },
      { type: "stats", data: dockerStats(), ts: 0 },
    ]
    for (const frame of frames()) ws.send(JSON.stringify(frame))
    stopBeat = beat(ws, frames)
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")
  await expect(head(page, "Containers")).toContainText("cores")
  const prometheus = card(page, "monitoring-prometheus")
  await expect(prometheus.locator(".animate-breathe")).toHaveCount(1)

  // Everything the section says from here on, as it happens: a flicker
  // between two samples is what this is about.
  const section = page.getByRole("region", { name: "Containers" })
  await section.evaluate((region) => {
    const log: { at: number; head: string; breathing: number }[] = []
    Object.assign(window, { containersSaid: log })
    const note = () =>
      log.push({
        at: performance.now(),
        head: region.querySelector("[data-slot=panel-count]")?.textContent ?? "",
        breathing: region.querySelectorAll(".animate-breathe").length,
      })
    new MutationObserver(note).observe(region, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    })
  })
  stopBeat()
  const closedAt = await page.evaluate(() => performance.now())
  await socket!.close()
  // The dots stop at once; the words wait out a blip's few seconds.
  await expect(cards(page).locator(".animate-breathe")).toHaveCount(0)
  await expect(head(page, "Containers")).toHaveText("Not updating", { timeout: 10_000 })
  // The last frame stays on the cards; it is the head that says it is old.
  await expect(prometheus).toContainText("890.0 MB")
  // Through the retries that follow, each opened and closed without a frame.
  // Fixed wait for a non-event: the retries draw no frame.
  await page.waitForTimeout(6_000)
  const said = await page.evaluate(
    () =>
      (window as unknown as { containersSaid: { at: number; head: string; breathing: number }[] })
        .containersSaid,
  )
  // Once the dots had stopped, no open brought them back.
  const still = said.findIndex((each) => each.breathing === 0)
  expect(still).toBeGreaterThanOrEqual(0)
  expect(said.slice(still).filter((each) => each.breathing > 0)).toEqual([])
  // The words came after the blip's few seconds, and once said they stayed.
  const stale = said.findIndex((each) => each.head === "Not updating")
  expect(stale).toBeGreaterThanOrEqual(0)
  expect(said[stale].at - closedAt).toBeGreaterThan(2_500)
  expect(said.slice(stale).filter((each) => each.head !== "Not updating")).toEqual([])
})

// And back: the first frame after a drop restarts the dots and takes the
// words away, or a page that lost its socket once said *Not updating* for good.
test("the head and the dots come back with the first frame after a drop", async ({ page }) => {
  await mockDockerEngine(page)
  let socket: WebSocketRoute | undefined
  let stopBeat = () => {}
  let backFrom = Infinity
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    // Refused a moment after each opens until the head has said it.
    if (socket && Date.now() < backFrom) {
      setTimeout(() => void ws.close(), 300)
      return
    }
    socket = ws
    const frames = () => [
      { type: "containers", data: DOCKER_CONTAINERS, ts: 0 },
      { type: "stats", data: dockerStats(), ts: 0 },
    ]
    for (const frame of frames()) ws.send(JSON.stringify(frame))
    stopBeat = beat(ws, frames)
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")
  const prometheus = card(page, "monitoring-prometheus")
  await expect(prometheus.locator(".animate-breathe")).toHaveCount(1)
  stopBeat()
  await socket!.close()
  await expect(head(page, "Containers")).toHaveText("Not updating", { timeout: 10_000 })
  await expect(cards(page).locator(".animate-breathe")).toHaveCount(0)
  backFrom = Date.now()
  // The backoff's next retry is at most a few seconds off here.
  await expect(prometheus.locator(".animate-breathe")).toHaveCount(1, { timeout: 20_000 })
  await expect(head(page, "Containers")).toContainText("cores")
})

// A Docker daemon that hangs blocks the listing behind the feed: the socket
// stays open and sends nothing. Three of its own beats of silence is a feed
// that stopped.
test("a feed that goes silent on an open socket reads as not updating", async ({ page }) => {
  // When the head first says it, recorded by the page from its first paint on
  // the wall clock this side reads too: under load the silence can run out
  // before a test that waits to look attaches anything.
  await page.addInitScript(() => {
    const at = window as unknown as { staleAt?: number }
    new MutationObserver(() => {
      if (at.staleAt !== undefined) return
      const head = document.querySelector("section[aria-label=Containers] [data-slot=panel-count]")
      if (head?.textContent === "Not updating") at.staleAt = Date.now()
    }).observe(document, { subtree: true, childList: true, characterData: true })
  })
  await mockDockerEngine(page)
  let lastAt = 0
  let beats = 0
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    // Four beats two seconds apart, as a healthy feed sends; then nothing, and
    // the socket left open.
    const send = () => {
      ws.send(JSON.stringify({ type: "containers", data: DOCKER_CONTAINERS, ts: 0 }))
      ws.send(JSON.stringify({ type: "stats", data: dockerStats(), ts: 0 }))
      lastAt = Date.now()
      beats += 1
    }
    send()
    const timer = setInterval(() => {
      if (beats >= 4) return clearInterval(timer)
      send()
    }, 2_000)
    ws.onClose(() => clearInterval(timer))
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")
  const prometheus = card(page, "monitoring-prometheus")
  await expect(prometheus.locator(".animate-breathe")).toHaveCount(1)
  await expect(head(page, "Containers")).toHaveText("Not updating", { timeout: 30_000 })
  const staleAt = await page.evaluate(() => (window as unknown as { staleAt?: number }).staleAt)
  expect(staleAt, "the page recorded when the head first said it").toBeDefined()
  expect(beats, "the feed beat four times before it went quiet").toBe(4)
  // Three two-second gaps after the last frame (six seconds), not at once.
  expect(staleAt! - lastAt).toBeGreaterThan(5_000)
  await expect(cards(page).locator(".animate-breathe")).toHaveCount(0)
  await expect(prometheus).toContainText("890.0 MB")
})

// A reconnect early in a hang: the feed hands back the pair from before it,
// still inside its window, and the page reads its silence by the pace it had
// learnt, which outlives the close. Forgotten at the close, the page breathed
// over the old figures for thirty seconds.
test("a reconnect early in a hang keeps the feed's pace", async ({ page }) => {
  await mockDockerEngine(page)
  let first: WebSocketRoute | undefined
  let lastAt = 0
  let beats = 0
  let backAt = 0
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    const pair = () => {
      ws.send(JSON.stringify({ type: "containers", data: DOCKER_CONTAINERS, ts: 0 }))
      ws.send(JSON.stringify({ type: "stats", data: dockerStats(), ts: 0 }))
    }
    if (first) {
      // The reconnect: the pair the feed still holds, and nothing after it.
      pair()
      backAt = Date.now()
      return
    }
    first = ws
    // Four beats two seconds apart, then the daemon hangs.
    const send = () => {
      pair()
      lastAt = Date.now()
      beats += 1
    }
    send()
    const timer = setInterval(() => {
      if (beats >= 4) return clearInterval(timer)
      send()
    }, 2_000)
    ws.onClose(() => clearInterval(timer))
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")
  const prometheus = card(page, "monitoring-prometheus")
  await expect(prometheus.locator(".animate-breathe")).toHaveCount(1)
  await expect.poll(() => beats, { timeout: 15_000 }).toBe(4)
  // Three seconds into the hang the connection drops, and comes straight back.
  // Fixed wait: the drop is timed three seconds into the hang; the time is what the test sets up.
  await page.waitForTimeout(Math.max(0, lastAt + 3_000 - Date.now()))
  await first!.close()
  await expect.poll(() => backAt, { timeout: 10_000 }).toBeGreaterThan(0)
  // The replayed pair brings the dots back and clears the words...
  await expect(prometheus.locator(".animate-breathe")).toHaveCount(1)
  await expect(head(page, "Containers")).not.toHaveText("Not updating")
  // ...and the page's own six seconds, not thirty, call the feed stopped again.
  await expect(head(page, "Containers")).toHaveText("Not updating", { timeout: 12_000 })
  expect(Date.now() - backAt).toBeLessThan(12_000)
  await expect(cards(page).locator(".animate-breathe")).toHaveCount(0)
})

// A host with hundreds of running containers takes seconds a half-cycle:
// its feed's silence is read against its own pace, so a slow, healthy feed
// never says it stopped.
test("a feed that beats slowly is not read as stopped", async ({ page }) => {
  test.setTimeout(60_000)
  await page.addInitScript(() => {
    const at = window as unknown as { staleAt?: number }
    new MutationObserver(() => {
      if (at.staleAt !== undefined) return
      const head = document.querySelector("section[aria-label=Containers] [data-slot=panel-count]")
      if (head?.textContent === "Not updating") at.staleAt = Date.now()
    }).observe(document, { subtree: true, childList: true, characterData: true })
  })
  await mockDockerEngine(page)
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    // The list, then its readings seven seconds later, then the list again
    // seven seconds after that: a cycle of fourteen.
    let turn = 0
    const send = () => {
      const frame =
        turn % 2 === 0
          ? { type: "containers", data: DOCKER_CONTAINERS, ts: 0 }
          : { type: "stats", data: dockerStats(), ts: 0 }
      ws.send(JSON.stringify(frame))
      turn += 1
    }
    send()
    const timer = setInterval(send, 7_000)
    ws.onClose(() => clearInterval(timer))
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")
  await expect(card(page, "monitoring-prometheus")).toContainText("890.0 MB", { timeout: 15_000 })
  // Fixed wait for a non-event: a slow, healthy feed is never said to have stopped.
  await page.waitForTimeout(25_000)
  expect(
    await page.evaluate(() => (window as unknown as { staleAt?: number }).staleAt),
    "a slow, healthy feed said it had stopped",
  ).toBeUndefined()
  await expect(card(page, "monitoring-prometheus").locator(".animate-breathe")).toHaveCount(1)
})

// The order drawn while the readings are on their way is the names', and it
// must not be held against them: here the names' order is the reverse of the
// memory, each within a quarter of the next, so a held name order would keep
// the three smallest.
test("the first readings sort the cards the list drew by name", async ({ page }) => {
  const climbing = [
    "automation-n8n",
    "monitoring-grafana",
    "monitoring-node-exporter",
    "monitoring-prometheus",
    "portainer",
    "shop-api",
    "shop-cache",
    "shop-db",
    "shop-web",
  ]
  const readings = Object.fromEntries(
    climbing.map((name, i) => [name, [1, Math.round(100 * 1.1 ** i) * MB] as [number, number]]),
  )
  await mockDockerEngine(page)
  let frame!: () => void
  const framed = new Promise<void>((resolve) => (frame = resolve))
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, async (ws) => {
    ws.send(JSON.stringify({ type: "containers", data: DOCKER_CONTAINERS, ts: 0 }))
    beat(ws, () => [{ type: "containers", data: DOCKER_CONTAINERS, ts: 0 }])
    await framed
    ws.send(JSON.stringify({ type: "stats", data: dockerStats(0, readings), ts: 0 }))
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")
  // Drawn by name while the readings wait.
  await expect
    .poll(() => names(page))
    .toEqual([
      "Open monitoring-uptime-kuma",
      "Open shop-worker",
      "Open automation-n8n",
      "Open monitoring-grafana",
      "Open monitoring-node-exporter",
    ])
  frame()
  await expect
    .poll(() => names(page))
    .toEqual([
      "Open monitoring-uptime-kuma",
      "Open shop-worker",
      "Open shop-web",
      "Open shop-db",
      "Open shop-cache",
    ])
})

for (const width of [1440, 390]) {
  test(`a container near its memory limit says so in words at ${width}px`, async ({ page }) => {
    // 470 MB of shop-api's 512 MB.
    await mockDockerEngine(page, { readings: { "shop-api": [38.4, 470 * MB] } })
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker")
    const api = card(page, "shop-api")
    await expect(api).toContainText("92% of its limit")
    // Said where it is drawn at this width: under the state, or on the phone's line.
    await expect(api.getByText("92% of its limit").filter({ visible: true })).toHaveCount(1)
  })
}

// The event log is empty after a restart of the dashboard; Docker still
// knows the kernel killed the worker, and the listing says so (`oomKilled`).
test("a kill for memory reads red when the event log has lost it", async ({ page }) => {
  const told = DOCKER_CONTAINERS.map((c) =>
    c.name === "shop-worker" ? { ...c, oomKilled: true } : c,
  )
  await mockDockerEngine(page, { containers: told, events: [] })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("2 containers failing")).toBeVisible()
  await expect(card(page, "shop-worker")).toContainText("Out of memory")
  const shop = page
    .getByRole("list", { name: "Compose projects" })
    .locator("[data-slot=choice-row]")
    .filter({ hasText: "shop" })
  await expect(shop.getByRole("img", { name: /worker killed for memory/ })).toHaveCount(1)
})

// Docker's flag is any process the kernel killed in the run: a worker killed
// an hour before, then docker stop's SIGKILL, is a 137 it marks. The event
// log holds the stop, and its word wins.
test("where the event log holds the exit, its word wins over Docker's flag", async ({ page }) => {
  const told = DOCKER_CONTAINERS.map((c) =>
    c.name === "shop-worker" ? { ...c, oomKilled: true } : c,
  )
  const worker = DOCKER_CONTAINERS.find((c) => c.name === "shop-worker")!
  const at = (ago: number) => new Date(Date.now() - ago).toISOString()
  const of = (action: string, ago: number, over: object = {}) => ({
    time: at(ago),
    type: "container",
    action,
    name: worker.name,
    id: worker.id,
    image: worker.image,
    stack: "shop",
    message: "",
    level: "notice",
    source: "daemon",
    ...over,
  })
  await mockDockerEngine(page, {
    containers: told,
    events: [
      of("die", 12 * 60_000, { exitCode: "137" }),
      of("kill", 12 * 60_000 + 10_000),
      of("oom", 60 * 60_000),
    ],
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")
  const identity = page.locator("[data-slot='host-identity']")
  // Uptime Kuma alone: the worker was stopped.
  await expect(identity.getByText("1 container failing")).toBeVisible()
  const rows = activity(page).locator("[data-slot=row]")
  await expect(rows.filter({ hasText: "shop-worker" })).toContainText("stopped")
  const shop = page
    .getByRole("list", { name: "Compose projects" })
    .locator("[data-slot=choice-row]")
    .filter({ hasText: "shop" })
  await expect(shop.getByRole("img", { name: /worker killed for memory/ })).toHaveCount(0)
})

test("without the verdict or the log, a 137 is the stop it may have been", async ({ page }) => {
  await mockDockerEngine(page, { events: [] })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("1 container failing")).toBeVisible()
  await expect(card(page, "shop-worker")).toHaveCount(0)
})

test("Activity names the last thing each container did, and opens the ones still there", async ({
  page,
}) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")

  const section = page.getByRole("region", { name: "Activity" })
  // One row a container, so the head counts containers.
  await expect(section.locator("[data-slot=panel-count]")).toHaveText(
    "4 containers changed in the last day",
  )
  const rows = activity(page).locator("[data-slot=row]")
  await expect(rows).toHaveCount(4)
  // An OOM kill and its exit are one line, and the crash before it is counted.
  await expect(rows.nth(0)).toContainText("shop-worker")
  await expect(rows.nth(0)).toContainText("killed for memory · 2 crashes")
  // The fixture's clock was read when its worker loaded it, so the age is a pattern.
  await expect(rows.nth(0)).toContainText(/\d+m ago/)
  await expect(rows.nth(1)).toContainText("failing its health check")
  // Two days ago is not recent.
  await expect(activity(page)).not.toContainText("mailhog")

  // The exit reads one age on its row and on its card.
  const age = await rows.nth(0).locator("time").innerText()
  await expect(card(page, "shop-worker")).toContainText(age)

  await rows.nth(0).getByRole("link").click()
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${id("shop-worker")}$`), NAVIGATION)
})

// The backend's log starts again with every restart of the dashboard, a
// self-update overnight among them: an hour of it is not a quiet day.
test("a quiet log younger than a day says since when it was listening", async ({ page }) => {
  await mockDockerEngine(page, {
    events: [],
    since: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")
  const section = page.getByRole("region", { name: "Activity" })
  await expect(section).toContainText(
    /Nothing has started, stopped or failed since the dashboard began listening, (59m|1h) ago\./,
  )
  await expect(section).not.toContainText("in the last day")
})

test("Activity says it when its events stop arriving", async ({ page }) => {
  await mockDockerEngine(page)
  let socket: WebSocketRoute | undefined
  await page.routeWebSocket(/\/api\/v1\/docker\/events\/stream/, (ws) => {
    // Every retry is accepted and closed a moment later without its first
    // frame, as a proxy that drops upgraded connections does: an open alone
    // is not the feed back.
    if (socket) {
      setTimeout(() => void ws.close(), 300)
      return
    }
    socket = ws
    ws.send(JSON.stringify({ type: "events", data: ENGINE_EVENTS, ts: 0 }))
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")
  await expect(head(page, "Activity")).toHaveText("4 containers changed in the last day")
  // What the head says from here on, as it happens.
  await page.getByRole("region", { name: "Activity" }).evaluate((region) => {
    const log: string[] = []
    Object.assign(window, { activitySaid: log })
    new MutationObserver(() =>
      log.push(region.querySelector("[data-slot=panel-count]")?.textContent ?? ""),
    ).observe(region, { subtree: true, childList: true, characterData: true })
  })
  await socket!.close()
  await expect(head(page, "Activity")).toHaveText("Not updating", { timeout: 10_000 })
  // Through the retries that follow, once said it stays.
  // Fixed wait for a non-event: "Not updating" stays through the retries.
  await page.waitForTimeout(5_000)
  const said = await page.evaluate(
    () => (window as unknown as { activitySaid: string[] }).activitySaid,
  )
  const stale = said.indexOf("Not updating")
  expect(stale).toBeGreaterThanOrEqual(0)
  expect(said.slice(stale).filter((each) => each !== "Not updating")).toEqual([])
  // What was read stays.
  await expect(activity(page).locator("[data-slot=row]")).toHaveCount(4)
})

// The other half. The backend opens every events stream with its buffered
// past, `[]` where there is none (a dashboard a self-update has just restarted
// has nothing to replay), and that empty frame is all that says the feed is
// back: read as nothing, the head said *Not updating* for good after every
// update of a quiet host.
test("Activity's Not updating clears when its feed comes back with nothing to replay", async ({
  page,
}) => {
  await mockDockerEngine(page)
  let socket: WebSocketRoute | undefined
  let quietFrom = Infinity
  await page.routeWebSocket(/\/api\/v1\/docker\/events\/stream/, (ws) => {
    if (!socket) {
      socket = ws
      ws.send(JSON.stringify({ type: "events", data: ENGINE_EVENTS, ts: 0 }))
      return
    }
    // Refused a moment after each opens until the head has said it, then
    // back, with an empty past.
    if (Date.now() < quietFrom) {
      setTimeout(() => void ws.close(), 300)
      return
    }
    ws.send(JSON.stringify({ type: "events", data: [], ts: 0 }))
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")
  await expect(head(page, "Activity")).toHaveText("4 containers changed in the last day")
  await socket!.close()
  await expect(head(page, "Activity")).toHaveText("Not updating", { timeout: 10_000 })
  quietFrom = Date.now()
  // The backoff's next retry is at most a few seconds off here.
  await expect(head(page, "Activity")).toHaveText("4 containers changed in the last day", {
    timeout: 20_000,
  })
})

test.describe("on a 320px touch phone", () => {
  test.use({ viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true })

  test("large text keeps the container name, memory and failure in view", async ({ page }) => {
    await mockDockerEngine(page)
    await page.goto("/docker")
    const name = "monitoring-uptime-kuma"
    const unhealthy = card(page, name)
    const killed = card(page, "shop-worker")
    await expect(unhealthy).toContainText("131.0 MB")
    await risen(page)
    for (const scale of [150, 200]) {
      const large = await page.addStyleTag({ content: `html {font-size:${scale}% !important}` })
      const version = page.locator("[data-slot=host-identity]").getByText("29.2.0", { exact: true })
      await version.scrollIntoViewIfNeeded()
      await expectTextFits(version)
      await unhealthy.evaluate((row) => row.scrollIntoView({ block: "center" }))
      await expectTextFits(unhealthy.getByTitle(name))
      for (const text of ["131.0 MB", "Unhealthy", "for 6h"]) {
        await expectTextFits(unhealthy.getByText(text, { exact: true }).filter({ visible: true }))
      }
      await killed.scrollIntoViewIfNeeded()
      await expectTextFits(
        killed.getByText("Out of memory", { exact: true }).filter({ visible: true }),
      )
      await large.evaluate((style) => {
        style.parentNode?.removeChild(style)
      })
    }
  })

  test("large text keeps the container, event and time together in Activity", async ({ page }) => {
    await mockDockerEngine(page)
    await page.goto("/docker")
    const rows = activity(page).locator("[data-slot=row]")
    await expect(rows).toHaveCount(4)
    await risen(page)
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    for (const [name, image, event] of [
      ["shop-worker", "node:22-alpine", "killed for memory · 2 crashes"],
      ["monitoring-uptime-kuma", "louislam/uptime-kuma:1", "failing its health check"],
    ]) {
      const row = rows.filter({ hasText: name })
      await row.scrollIntoViewIfNeeded()
      await expectTextFits(row.getByTitle(name))
      await expectTextFits(row.getByText(image, { exact: true }))
      await expectTextFits(row.getByText(event, { exact: true }))
      await expect(row.locator("time")).toBeInViewport({ ratio: 1 })
    }
  })

  test("a note that is not listening keeps its words and its way on inside its box", async ({
    page,
  }) => {
    await mockDockerEngine(page, { events: [], listening: false })
    await page.goto("/docker")
    const note = page.getByRole("region", { name: "Activity" }).locator("[data-slot=empty-note]")
    await expect(note).toContainText("The dashboard is not listening to Docker's events.")
    await expect(note.getByRole("link", { name: "Events" })).toBeVisible()
    const spill = await note.evaluate((box) => {
      const outer = box.getBoundingClientRect()
      const inner = [...box.querySelectorAll("*")].map((el) => el.getBoundingClientRect())
      return Math.max(...inner.map((r) => r.bottom)) - outer.bottom
    })
    expect(spill).toBeLessThanOrEqual(0)
  })
})

test("events that could not be read say so, not that nothing happened", async ({ page }) => {
  await mockDockerEngine(page)
  let failing = true
  // Nothing down the socket either, or what it replays would be the answer.
  await page.routeWebSocket(/\/api\/v1\/docker\/events\/stream/, () => {})
  await page.route(/\/api\/v1\/docker\/events(\?|$)/, async (route) => {
    if (!failing) return route.fallback()
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "internal", message: "docker: timeout" } }),
    })
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")

  const section = page.getByRole("region", { name: "Activity" })
  await expect(section).toContainText("Docker's events could not be read.")
  await expect(section).not.toContainText("Nothing has started")
  failing = false
  await section.getByRole("button", { name: "Try again" }).click()
  await expect(activity(page).locator("[data-slot=row]")).toHaveCount(4)
})

test("an event that lands while the page is open joins Activity", async ({ page }) => {
  const mocks = await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")

  const rows = activity(page).locator("[data-slot=row]")
  await expect(rows).toHaveCount(4)
  mocks.emit({
    time: new Date().toISOString(),
    type: "container",
    action: "restart",
    name: "monitoring-grafana",
    id: id("monitoring-grafana"),
    image: "grafana/grafana:11.4.0",
    stack: "monitoring",
    message: "monitoring-grafana restarted",
    level: "notice",
    source: "compose",
  })
  await expect(rows.nth(0)).toContainText("monitoring-grafana")
  await expect(rows.nth(0)).toContainText("restarted")
  await expect(rows.nth(0)).toContainText("just now")
})

test("a change to a container that has gone is a line that opens nothing", async ({ page }) => {
  const mocks = await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")

  const rows = activity(page).locator("[data-slot=row]")
  await expect(rows).toHaveCount(4)
  mocks.emit({
    time: new Date().toISOString(),
    type: "container",
    action: "destroy",
    name: "shop-migrate",
    id: "0".repeat(64),
    image: "node:22-alpine",
    stack: "shop",
    message: "shop-migrate was removed",
    level: "info",
    source: "compose",
  })
  await expect(rows.nth(0)).toContainText("shop-migrate")
  await expect(rows.nth(0)).toContainText("removed")
  await expect(rows.nth(0).getByRole("link")).toHaveCount(0)
  await expect(rows.nth(1).getByRole("link")).toHaveCount(1)
})

for (const width of [1280, 390]) {
  test(`the page has its shape before anything is read, and nothing moves when it lands at ${width}px`, async ({
    page,
  }) => {
    await mockDockerEngine(page)
    await page.setViewportSize({ width, height: 900 })
    // A first visit, which each list remembers its length from.
    await page.goto("/docker")
    await expect(cards(page)).toHaveCount(5)
    await expect(activity(page).locator("[data-slot=row]")).toHaveCount(4)
    await expect(page.getByRole("list", { name: "Compose projects" })).toBeVisible()

    const land = await holdLists(page, { containers: DOCKER_CONTAINERS, events: ENGINE_EVENTS })
    await page.reload()
    await expect(
      page.getByRole("region", { name: "Containers" }).locator("[data-slot=choice-list-skeleton]"),
    ).toBeVisible()
    await risen(page)
    const before = await placeOf(page)

    land()
    const identity = page.locator("[data-slot='host-identity']")
    await expect(identity.getByText("2 containers failing")).toBeVisible()
    await expect(cards(page)).toHaveCount(5)
    await expect(activity(page).locator("[data-slot=row]")).toHaveCount(4)
    await expect(page.getByRole("list", { name: "Compose projects" })).toBeVisible()
    await expect(head(page, "Containers")).toContainText("GB")
    await risen(page)
    // Every block, on a phone too, where Activity stands between the cards and the projects.
    expect(await placeOf(page)).toEqual(before)
  })

  // The commonest client box: a couple of containers and a quiet day. Five
  // ghosts each, landing as two cards and a sentence, moved the projects up.
  test(`a small host's page holds still when it lands at ${width}px`, async ({ page }) => {
    const two = DOCKER_CONTAINERS.filter((c) => c.name === "shop-web" || c.name === "portainer")
    // Started by hand, with no compose project: each empty list is one card's or row's note.
    await mockDockerEngine(page, { containers: two, events: [], stacks: [] })
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker")
    await expect(cards(page)).toHaveCount(2)
    const quiet = page.getByRole("region", { name: "Activity" })
    await expect(quiet).toContainText("Nothing has started, stopped or failed in the last day.")

    const land = await holdLists(page, { containers: two, events: [] })
    await page.reload()
    const ghosts = page
      .getByRole("region", { name: "Containers" })
      .locator("[data-slot=choice-list-skeleton] > li")
    await expect(ghosts).toHaveCount(2)
    await expect(quiet.locator("[data-slot=rows-skeleton] > li")).toHaveCount(1)
    await risen(page)
    const before = await placeOf(page)

    land()
    await expect(cards(page)).toHaveCount(2)
    await expect(quiet).toContainText("Nothing has started, stopped or failed in the last day.")
    const projects = page.locator("[data-slot=panel]").filter({
      has: page.getByRole("heading", { name: /Compose projects/ }),
    })
    await expect(projects).toContainText("No compose projects on this server.")
    await risen(page)
    expect(await placeOf(page)).toEqual(before)
    // The projects' note is a card's height, which is what it waits as next time.
    const note = await projects.locator("[data-slot=empty-note]").boundingBox()
    const one = await cards(page).first().boundingBox()
    expect(note!.height).toBeCloseTo(one!.height, 2)
  })
}

// A real server's figures are wider than the fixture's: on a phone the head
// says the memory alone, so it stays one line and no card moves when they land.
test("on a phone the containers' head keeps one line with a big machine's figures", async ({
  page,
}) => {
  await mockDockerEngine(page, {
    info: { NCPU: 64, MemTotal: 251 * GB },
    readings: { "shop-db": [820, 96 * GB], "automation-n8n": [425, 27.4 * GB] },
  })
  let frame!: () => void
  const framed = new Promise<void>((resolve) => (frame = resolve))
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, async (ws) => {
    ws.send(JSON.stringify({ type: "containers", data: DOCKER_CONTAINERS, ts: 0 }))
    beat(ws, () => [{ type: "containers", data: DOCKER_CONTAINERS, ts: 0 }])
    await framed
    ws.send(
      JSON.stringify({
        type: "stats",
        data: dockerStats(0, { "shop-db": [820, 96 * GB], "automation-n8n": [425, 27.4 * GB] }),
        ts: 0,
      }),
    )
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker")
  await expect(cards(page)).toHaveCount(5)
  await risen(page)
  const section = page.getByRole("region", { name: "Containers" })
  const header = section.locator("[data-slot=panel-header]")
  const top = async () => (await cards(page).first().boundingBox())!.y
  const waiting = { top: await top(), header: (await header.boundingBox())!.height }

  frame()
  await expect(drawnFigures(page)).toHaveText(/^\d+\.\d GB$/, { useInnerText: true })
  await expect(head(page, "Containers")).toContainText("of 64 cores")
  await risen(page)
  expect({ top: await top(), header: (await header.boundingBox())!.height }).toEqual(waiting)
  // One line: the head is no taller than the one beside it, whose count is short.
  const activityHead = page
    .getByRole("region", { name: "Activity" })
    .locator("[data-slot=panel-header]")
  const beside = (await activityHead.boundingBox())!.height
  expect((await header.boundingBox())!.height).toBeCloseTo(beside, 2)
})

// Half of a 1024px screen left a card one letter of its name: the pairs stand
// side by side from xl, and every name keeps room to be read.
for (const width of [768, 1024, 1152, 1280]) {
  test(`every card keeps a readable name at ${width}px`, async ({ page }) => {
    await mockDockerEngine(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker")
    await expect(cards(page)).toHaveCount(5)
    const projects = page
      .getByRole("list", { name: "Compose projects" })
      .locator("[data-slot=choice-row]")
    await expect(projects).toHaveCount(DOCKER_STACKS.length)
    await risen(page)
    const measure = (rows: ReturnType<typeof cards>) =>
      rows.evaluateAll((all) =>
        all.map((each) => {
          const name = each.querySelector("a[aria-label^='Open ']")!.getBoundingClientRect()
          return { name: name.width, height: each.getBoundingClientRect().height }
        }),
      )
    const containerCards = await measure(cards(page))
    const projectCards = await measure(projects)
    for (const each of [...containerCards, ...projectCards]) {
      expect(each.name).toBeGreaterThanOrEqual(80)
    }
    // One height, the containers' cards and the projects' alike.
    expect(new Set([...containerCards, ...projectCards].map((each) => each.height)).size).toBe(1)
  })
}

for (const width of [1280, 390]) {
  test(`the compose projects are cards of one height that open their stack at ${width}px`, async ({
    page,
  }) => {
    await mockDockerEngine(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker")

    const projects = page
      .getByRole("list", { name: "Compose projects" })
      .locator("[data-slot=choice-row]")
    await expect(projects).toHaveCount(DOCKER_STACKS.length)
    await risen(page)
    // A project with five services, one with one and one never deployed: one height.
    const boxes = await projects.evaluateAll((all) =>
      all.map((each) => {
        const box = each.getBoundingClientRect()
        return { height: box.height, top: box.top }
      }),
    )
    expect(new Set(boxes.map((box) => box.height)).size).toBe(1)
    const steps = boxes.slice(1).map((box, index) => Math.round(box.top - boxes[index].top))
    expect(new Set(steps).size).toBe(1)
    // The containers' cards above them are drawn at the same height.
    const containerHeights = await cards(page).evaluateAll((all) =>
      all.map((each) => each.getBoundingClientRect().height),
    )
    expect(new Set([...containerHeights, boxes[0].height]).size).toBe(1)

    const shop = projects.filter({ hasText: "shop" })
    // Four products in a box of three tiles: two and the count, inside the
    // box ("+1shop" was the count run out of it into the name; three tiles
    // and "+1" were 88px in 76).
    expect(await logoSpill(shop)).toBeLessThanOrEqual(0)
    // The strip of its services' states is drawn where there is room for it,
    // the worker red because the event log says the kernel killed it.
    await expect(shop.getByRole("img", { name: /worker killed for memory/ })).toHaveCount(
      width === 390 ? 0 : 1,
    )
    // A service killed for memory makes the project Failing, as the Stacks list says it.
    await expect(shop).toContainText("Failing")
    await expect(shop).not.toContainText("Partially running")
    await shop.getByRole("link", { name: "Open shop" }).click()
    await expect(page).toHaveURL(/\/docker\/stacks\/shop$/, NAVIGATION)
  })
}

// The Containers page's reading of what is the dashboard's own, on the cards.
test("a container the dashboard runs for a feature is drawn as the dashboard", async ({ page }) => {
  const told = DOCKER_CONTAINERS.map((c) =>
    c.name === "shop-db"
      ? { ...c, composeStack: "", labels: { "com.just-dashboard.ingress": "true" } }
      : c,
  )
  await mockDockerEngine(page, { containers: told })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")
  await expect(card(page, "shop-db").locator("[data-slot=dashboard-mark]")).toBeVisible()
  await expect(card(page, "shop-worker").locator("[data-slot=dashboard-mark]")).toHaveCount(0)
})

// Known to the server by the data directory it mounts, which nothing listed
// here says: drawn as the dashboard, as the Stacks list and its page draw it.
test("a project the server says is the dashboard's own is drawn as the dashboard", async ({
  page,
}) => {
  const stacks = DOCKER_STACKS.map((stack, i) => (i === 2 ? { ...stack, own: true } : stack))
  await mockDockerEngine(page, { stacks })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")
  const projects = page
    .getByRole("list", { name: "Compose projects" })
    .locator("[data-slot=choice-row]")
  const named = (name: string) =>
    projects.filter({ has: page.getByRole("link", { name: `Open ${name}` }) })
  await expect(
    named(DOCKER_STACKS[2].name).locator("[data-slot=dashboard-mark]:visible"),
  ).toHaveCount(1)
  await expect(named("shop").locator("[data-slot=dashboard-mark]")).toHaveCount(0)
})

// Every compose-installed client has the dashboard's own project: on a phone
// its mark alone stands in the 36px box, where its mark and a product were
// 52px and ran into the name.
test("on a phone the dashboard's own project keeps its mark inside its box", async ({ page }) => {
  const own = {
    ...DOCKER_STACKS[2],
    name: "just-dashboard",
    workingDir: "/opt/just-dashboard",
    configFiles: ["/opt/just-dashboard/docker-compose.yml"],
    services: [{ ...DOCKER_STACKS[2].services[0], name: "caddy", image: "caddy:2.10" }],
    declared: ["caddy"],
  }
  await mockDockerEngine(page, { stacks: [...DOCKER_STACKS, own] })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker")
  const projects = page
    .getByRole("list", { name: "Compose projects" })
    .locator("[data-slot=choice-row]")
  await expect(projects).toHaveCount(DOCKER_STACKS.length + 1)
  await risen(page)
  for (const name of ["just-dashboard", "shop", "monitoring"]) {
    const row = projects.filter({ has: page.getByRole("link", { name: `Open ${name}` }) })
    expect(await logoSpill(row), name).toBeLessThanOrEqual(0)
  }
})

test("on a phone each card keeps its state and nothing is cut off", async ({ page }) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker")
  await expect(cards(page)).toHaveCount(5)

  await expect(card(page, "shop-worker")).toContainText("Out of memory")
  await expect(card(page, "monitoring-prometheus")).toContainText("890.0 MB")
  await expect(page.locator("[data-slot='host-identity']")).toContainText("2 containers failing")
  for (const each of [cards(page).first(), activity(page).locator("[data-slot=row]").first()]) {
    const box = await each.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  }
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)
  // The figure that ends the name's line stands as far in from the card's edge
  // as the logos' column does from the other: the columns hidden on a phone
  // leave no second margin.
  for (const one of await cards(page).filter({ hasText: "MB" }).all()) {
    const [edge, leading, figure] = await Promise.all([
      one.boundingBox(),
      one.locator("span.w-9").first().boundingBox(),
      one.locator("span.numeric.ml-auto").boundingBox(),
    ])
    const inset = leading!.x - edge!.x
    expect(edge!.x + edge!.width - (figure!.x + figure!.width)).toBeCloseTo(inset, 0)
  }
})

test("a read-only account sees no command it cannot use", async ({ page }) => {
  // With a sweep worth offering, so the cleanup's absence is the capability's doing.
  await mockDockerEngine(page, { disk: WORTH_A_SWEEP })
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(READ_ONLY),
    }),
  )
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")
  await expect(cards(page)).toHaveCount(5)

  await expect(page.getByRole("link", { name: "Open Projects" })).toHaveCount(0)
  const disk = page.getByRole("region", { name: "Disk" })
  await expect(disk).toBeVisible()
  await expect(page.getByRole("heading", { name: "Docker cleanup" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /Clean up|Reclaim/ })).toHaveCount(0)
  await expect(disk).toContainText("An administrator could reclaim 2.2 GB of that.")
  // A volume nothing mounts may be the only copy of something: every reader is told.
  await expect(disk.locator("[data-unused-volumes]")).toHaveText(
    "2 volumes are attached to nothing, 840.0 MB.",
  )
  await expect(disk.getByRole("link", { name: "2 volumes" })).toHaveAttribute(
    "href",
    "/docker/volumes",
  )
  // Reading is still whole: the containers, what happened to them and the projects.
  await expect(page.getByRole("link", { name: "Open shop-db", exact: true })).toBeVisible()
  await expect(activity(page)).toBeVisible()
  await expect(page.getByRole("list", { name: "Compose projects" })).toBeVisible()
})

// The sentence counts images and build cache: a sweep the unused volumes
// make worth it is not "not worth a sweep".
test("the disk does not call a sweep not worth it over gigabytes of unused volumes", async ({
  page,
}) => {
  await mockDockerEngine(page, {
    disk: { volumes: { ...DOCKER_DISK.volumes, reclaimable: 3 * GB } },
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")
  const disk = page.getByRole("region", { name: "Disk" })
  await expect(disk).toContainText("Only 600.0 MB of images and build cache could be reclaimed.")
  await expect(disk).not.toContainText("not worth a sweep")
  await expect(disk.locator("[data-unused-volumes]")).toHaveText(
    "2 volumes are attached to nothing, 3.0 GB.",
  )
})

for (const width of [1280, 390]) {
  test(`an administrator is offered the cleanup, its volumes named whole at ${width}px`, async ({
    page,
  }) => {
    await mockDockerEngine(page, { disk: WORTH_A_SWEEP })
    await page.route("**/api/v1/docker/cleanup/preview", (route) =>
      route.fulfill({
        json: {
          categories: [
            {
              key: "unused-images",
              label: "Unused images",
              items: 6,
              reclaimable: 2 * GB,
              recommended: true,
              destroys: false,
              cost: "A rollback to one of them pulls it again",
              examples: [],
            },
            {
              key: "volumes",
              label: "Volumes attached to nothing",
              items: 2,
              reclaimable: 840 * MB,
              recommended: false,
              destroys: true,
              cost: "This destroys data permanently.",
              examples: ["blog_db", "blog_content"],
            },
          ],
        },
      }),
    )
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker")
    const cleanup = page.getByRole("region", { name: "Docker cleanup" })
    await expect(cleanup).toBeVisible()
    await expect(page.getByRole("heading", { name: "Disk" })).toHaveCount(0)
    const label = cleanup.locator("label[for='cleanup-volumes'] > span").first()
    await expect(label).toHaveText("Volumes attached to nothing")
    expect((await label.boundingBox())!.width).toBeGreaterThanOrEqual(80)
    // "destroys data" in words at every width: beside the name from `sm`, and
    // on a phone in the item count's column, which leaves the name its room.
    const row = cleanup.locator("li").filter({ has: page.locator("#cleanup-volumes") })
    const drawn = row.getByText("destroys data", { exact: true })
    await expect(drawn.filter({ visible: true })).toHaveCount(1)
    await expect(row.locator("label").getByText("destroys data", { exact: true })).toBeVisible({
      visible: width !== 390,
    })
    // And the checkbox is named with it at every width, for a screen reader.
    await expect(page.getByRole("checkbox", { name: /destroys data/ })).toHaveCount(1)
    // And on one line: every category's row is one height, less the hairline
    // between rows.
    const heights = await cleanup.locator("ul > li").evaluateAll((all) =>
      all.map((each) => {
        const style = getComputedStyle(each)
        const rules = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)
        return Math.round(each.getBoundingClientRect().height - rules)
      }),
    )
    expect(heights).toHaveLength(2)
    expect(new Set(heights).size).toBe(1)
  })
}

test("the cleanup names what a choice takes with it", async ({ page }) => {
  await mockDockerEngine(page, { disk: WORTH_A_SWEEP })
  const category = (key: string, label: string, items: number, recommended: boolean) => ({
    key,
    label,
    items,
    reclaimable: items * 100 * MB,
    recommended,
    destroys: false,
    cost: "It comes back.",
    examples: [],
  })
  await page.route("**/api/v1/docker/cleanup/preview", (route) =>
    route.fulfill({
      json: {
        categories: [
          category("unused-images", "Images no container is using", 3, false),
          category("dangling-images", "Untagged images", 2, true),
          category("containers", "Stopped containers", 1, true),
        ],
      },
    }),
  )
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")
  const cleanup = page.getByRole("region", { name: "Docker cleanup" })
  const untagged = cleanup.getByRole("checkbox", { name: /Untagged images/ })
  await expect(untagged).toBeChecked()
  await expect(untagged).toBeEnabled()
  // As offered, the containers go before the untagged images' prune, so an untagged image only
  // they use goes too. Whether there is one the preview cannot say, so the row says nothing
  // beside its name and the confirm says it as a possibility.
  await expect(cleanup.getByText("and their images", { exact: true })).toHaveCount(0)
  await cleanup.getByRole("button", { name: /Reclaim/ }).click()
  await expect(page.getByRole("dialog")).toContainText(
    "Any untagged image only the stopped containers use goes with them.",
  )
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await untagged.click()
  // The unused images' prune takes the untagged too: chosen with them, and held.
  await cleanup.getByRole("checkbox", { name: /Images no container is using/ }).click()
  await expect(untagged).toBeChecked()
  await expect(untagged).toBeDisabled()
  await expect(cleanup.getByText("with the unused", { exact: true })).toBeVisible()
  // The containers go first, so the images they were made from go with the unused: said in the row.
  await expect(cleanup.getByText("and their images", { exact: true })).toBeVisible()
  await expect(cleanup.getByRole("button", { name: /Reclaim 600\.0 MB/ })).toBeVisible()
  await cleanup.getByRole("button", { name: /Reclaim/ }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("Untagged images")
  await expect(dialog).toContainText(
    "The images the stopped containers were made from go with them.",
  )
  await expect(dialog).not.toContainText("Any untagged image")
  // The untagged the reader unticked go too, and the request says so rather than leaving it
  // to the server's `prune -a`.
  const sent: string[][] = []
  await page.route("**/api/v1/docker/cleanup", (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    sent.push((route.request().postDataJSON() as { categories: string[] }).categories)
    return route.fulfill({ json: { reports: [], reclaimed: 600 * MB } })
  })
  await dialog.getByRole("button", { name: "Remove" }).click()
  await expect.poll(() => sent.length).toBe(1)
  expect([...sent[0]].sort()).toEqual(["containers", "dangling-images", "unused-images"])
})

test("cleanup holds a missing preview and asks again when the volumes change", async ({ page }) => {
  await mockDockerEngine(page, { disk: WORTH_A_SWEEP })
  const cache = CLEANUP.categories.find((c) => c.key === "build-cache")!
  const volumes = CLEANUP.categories.find((c) => c.key === "volumes")!
  let categories = [cache, volumes]
  let gone = false
  const sent: string[][] = []
  await page.route("**/api/v1/docker/cleanup/preview", (route) =>
    gone
      ? route.fulfill({ status: 410, json: { error: { code: "gone", message: "No preview" } } })
      : route.fulfill({ json: { categories } }),
  )
  await page.route("**/api/v1/docker/cleanup", (route) => {
    sent.push(route.request().postDataJSON().categories)
    return route.fulfill({ json: { reports: [], reclaimed: MB } })
  })
  await page.goto("/docker")
  const cleanup = page.getByRole("region", { name: "Docker cleanup" })
  await cleanup.getByRole("checkbox", { name: /Volumes attached/ }).click()
  await cleanup.getByRole("button", { name: /Reclaim/ }).click()
  const question = page.getByRole("dialog", { name: "Remove volumes and reclaim disk" })
  const remove = question.getByRole("button", { name: "Remove", exact: true })
  await expect(question).toContainText("old_pgdata")
  await expect(remove).toBeEnabled()
  gone = true
  await nextRound(page)
  await expect(question).toContainText("Docker could not confirm what would be removed")
  await expect(question).not.toContainText("No volume is touched")
  await expect(remove).toBeDisabled()

  gone = false
  categories = [cache]
  await nextRound(page)
  await expect(question).toContainText("A selected category is no longer available")
  await expect(question).not.toContainText("No volume is touched")
  await expect(remove).toBeDisabled()

  categories = [cache, { ...volumes, examples: ["new_pgdata", "scratch"] }]
  await nextRound(page)
  await expect(question).toContainText("new_pgdata")
  await expect(remove).toBeDisabled()
  const acknowledge = question.getByRole("button", { name: "I have read it" })
  await acknowledge.click()
  // The press must check for a change that has not reached the poll yet.
  categories = [cache, { ...volumes, examples: ["replacement", "scratch"] }]
  await remove.click()
  await expect(question).toContainText("replacement")
  await expect(remove).toBeDisabled()
  expect(sent).toEqual([])
  await acknowledge.click()
  await remove.click()
  await expect(question).toBeHidden()
  expect(sent).toEqual([["build-cache", "volumes"]])
  await expect(cleanup.getByRole("checkbox", { name: /Volumes attached/ })).not.toBeChecked()
})

test("a server with nothing on it teaches rather than reports", async ({ page }) => {
  await mockDockerEngine(page, { containers: [], stacks: [] })
  let land!: () => void
  const held = new Promise<void>((resolve) => (land = resolve))
  await page.route("**/api/v1/docker/stacks/", async (route) => {
    await held
    await route.fallback()
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")

  // No containers, and the projects not read yet: the cards wait, rather than
  // saying there are none a moment before the page turns into the first run.
  const section = page.getByRole("region", { name: "Containers" })
  await expect(section.locator("[data-slot=choice-list-skeleton]")).toBeVisible()
  await expect(section.locator("[data-slot=empty-note]")).toHaveCount(0)
  land()
  await expect(page.getByText("Nothing is running on this server yet")).toBeVisible()
  await expect(page.getByText("Start from a template")).toBeVisible()
  await expect(page.getByRole("list", { name: "Containers" })).toHaveCount(0)
})

// Projects that are not up: no containers to name, and a note in one card's box.
test("a host with projects and no containers says so in one card's place", async ({ page }) => {
  await mockDockerEngine(page, { containers: [] })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")
  const section = page.getByRole("region", { name: "Containers" })
  const note = section.locator("[data-slot=empty-note]")
  await expect(note).toHaveText("No containers are on this server yet.")
  const projects = page.getByRole("list", { name: "Compose projects" })
  await expect(projects.locator("[data-slot=choice-row]")).toHaveCount(DOCKER_STACKS.length)
  // Both at rest: a box read during its rise is a hair off its own height.
  await risen(page)
  const card = await projects.locator("[data-slot=choice-row]").first().boundingBox()
  expect((await note.boundingBox())!.height).toBeCloseTo(card!.height, 2)
  // Nothing to sum: the head says nothing rather than a zero.
  await expect(head(page, "Containers")).toHaveCount(0)
})

test("a host where nothing is failing says so", async ({ page }) => {
  await mockDockerEngine(page, {
    containers: DOCKER_CONTAINERS.filter(
      (c) => c.name !== "shop-worker" && c.name !== "monitoring-uptime-kuma",
    ),
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("Nothing failing")).toBeVisible()
  await expect(identity.getByRole("button", { name: /failing/ })).toHaveCount(0)
  // Nothing in trouble: the busiest lead.
  expect((await settledNames(page))[0]).toBe("Open monitoring-prometheus")
})

test("containers that cannot be read leave the page on Docker's line with a way to try again", async ({
  page,
}) => {
  await mockDockerEngine(page)
  let failing = true
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, () => {})
  await page.route("**/api/v1/docker/containers/", async (route) => {
    if (!failing) return route.fallback()
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "internal", message: "docker: timeout" } }),
    })
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("Docker")
  await expect(identity).toContainText("The containers could not be read")
  await expect(page.locator("[data-slot=error-state]")).toContainText("docker: timeout")

  failing = false
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(cards(page)).toHaveCount(5)
  await expect(identity).toContainText("10 of 12 containers running")
})

// The Stacks page, its rail and the overview read the stacks in one order:
// a stack with a failing service first, then running, stopped and never
// deployed, each by name.
test("the compose projects stand failing first, as the Stacks page orders them", async ({
  page,
}) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")
  const projects = page
    .getByRole("list", { name: "Compose projects" })
    .locator("[data-slot=choice-row]")
  await expect(projects).toHaveCount(DOCKER_STACKS.length)
  const names = () =>
    projects.evaluateAll((all) =>
      all.map((each) => each.querySelector("a[aria-label^='Open ']")!.getAttribute("aria-label")),
    )
  await expect.poll(names).toEqual(["Open monitoring", "Open shop", "Open automation", "Open blog"])
})
