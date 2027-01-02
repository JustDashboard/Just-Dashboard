import { expect, test, type Page } from "@playwright/test"
import { PAGES } from "../../scripts/page-loads-pages"
import { ANSWERS_CHANNEL, FRESH_MS } from "../../src/lib/answers"
import { readsOf } from "../../src/lib/read-ahead"
import { READS } from "../../src/lib/read-ahead-pages"
import { WAIT_AT_MOST_MS } from "../../src/lib/remembered"
import { REST_MS } from "../../src/lib/routing/link-intent"
import { GRACE_MS } from "../../src/lib/waiting-since"
import { mockNetworks, NETWORKS } from "./docker-networks-fixture"
import { mockVolumes, user, VOLUMES } from "./docker-volumes-fixture"
import { holdRead, json, leave, open, slowly } from "./instant-fixture"
import { mockGroups } from "./network-egress-fixture"

/**
 * A page opened before is drawn at once with what it said, and is right a moment later
 * (`lib/answers.ts`). What must never be drawn from memory has a test of its own here: what the
 * reader just changed, another account's answers, and what the server has refused since.
 */

const LIST = "**/api/v1/docker/volumes/"

type Volumes = typeof VOLUMES

/** The volumes list, with the answer a test is about, held back for as long as it says. */
async function mockList(page: Page) {
  let held: Promise<void> | undefined
  const list = {
    volumes: VOLUMES as Volumes,
    status: 200,
    /** What the dashboard says with a status that is no answer. A proxy in front of it says nothing. */
    says: undefined as { code: string; message: string } | undefined,
    /** How long a refusal asks the reader to wait, in seconds. */
    wait: undefined as number | undefined,
    asked: 0,
    /** Answers nothing until what this returns is called. */
    hold() {
      let letGo = () => {}
      held = new Promise<void>((done) => (letGo = done))
      return () => {
        held = undefined
        letGo()
      }
    },
  }
  const mocks = await mockVolumes(page)
  await page.route(LIST, async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    list.asked++
    await held
    if (list.says) return json(route, { error: list.says }, list.status)
    if (list.status !== 200)
      return route.fulfill({
        status: list.status,
        headers: list.wait === undefined ? {} : { "Retry-After": String(list.wait) },
        // What a proxy writes for itself. It is no reason to give to anyone.
        contentType: "text/html",
        body: "<html>bad gateway</html>",
      })
    await json(route, list.volumes)
  })
  return { list, mocks }
}

const bones = (page: Page) =>
  page.locator("[data-workspace-shell-scroll] [data-slot=skeleton]").filter({ visible: true })
const link = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Sidebar" }).getByRole("link", { name, exact: true })
const row = (page: Page, name: string) => page.getByText(name, { exact: true }).first()

/** The notice's words round the age, with the moment itself in between for a screen reader. */
const READ_TEN_MINUTES_AGO = /Some of this page was read .*10m( \d+s)? ago/

/** The page opened, and its answers old enough that a page opened again asks for new ones. */
async function openVolumes(page: Page) {
  await page.goto("/docker/volumes")
  await slowly(row(page, VOLUMES[0].name)).toBeVisible()
  await page.waitForTimeout(FRESH_MS)
}

test("a page opened again draws what it last said at once, and then the new answer", async ({
  page,
}) => {
  const { list } = await mockList(page)
  await openVolumes(page)
  await link(page, "Networks").click()
  await slowly(page).toHaveURL(/\/docker\/networks$/)

  const answer = list.hold()
  list.volumes = [{ ...VOLUMES[0], name: "made_elsewhere" }, ...VOLUMES.slice(1)]
  await link(page, "Volumes").click()
  // Before the answer: the list as it was, and nothing grey.
  await expect(row(page, VOLUMES[0].name)).toBeVisible()
  await expect(bones(page)).toHaveCount(0)
  answer()
  await expect(row(page, "made_elsewhere")).toBeVisible()
  await expect(page.getByText(VOLUMES[0].name, { exact: true })).toHaveCount(0)
})

test("an answer that has not changed is asked for by its name, and stands", async ({ page }) => {
  await mockVolumes(page)
  let volumes: Volumes = VOLUMES
  const held: (string | undefined)[] = []
  await page.route(LIST, async (route) => {
    const tag = `W/"${volumes[0].name}"`
    const known = route.request().headers()["if-none-match"]
    held.push(known)
    await route.fulfill(
      known === tag
        ? { status: 304, headers: { ETag: tag } }
        : { json: volumes, headers: { ETag: tag } },
    )
  })
  await openVolumes(page)
  await link(page, "Networks").click()
  await slowly(page).toHaveURL(/\/docker\/networks$/)
  const unchanged = page.waitForResponse((answer) => answer.status() === 304)
  await link(page, "Volumes").click()
  await unchanged
  await slowly(row(page, VOLUMES[0].name)).toBeVisible()
  await expect(bones(page)).toHaveCount(0)

  volumes = [{ ...VOLUMES[0], name: "made_elsewhere" }, ...VOLUMES.slice(1)]
  await link(page, "Networks").click()
  await slowly(page).toHaveURL(/\/docker\/networks$/)
  await page.waitForTimeout(FRESH_MS)
  await link(page, "Volumes").click()
  await slowly(row(page, "made_elsewhere")).toBeVisible()
  expect(held[0]).toBeUndefined()
})

test("what a change can have touched is not drawn as it was before it", async ({ page }) => {
  const { list } = await mockList(page)
  await openVolumes(page)
  await link(page, "Networks").click()
  await slowly(page).toHaveURL(/\/docker\/networks$/)

  await changeElsewhere(page)
  const answer = list.hold()
  list.volumes = VOLUMES.slice(1)
  await link(page, "Volumes").click()
  await slowly(page).toHaveURL(/\/docker\/volumes$/)
  await expect(bones(page).first()).toBeVisible()
  await expect(page.getByText(VOLUMES[0].name, { exact: true })).toHaveCount(0)
  answer()
  await expect(row(page, VOLUMES[1].name)).toBeVisible()
  await expect(page.getByText(VOLUMES[0].name, { exact: true })).toHaveCount(0)
})

test("a refusal takes the page's remembered rows away", async ({ page }) => {
  const { list } = await mockList(page)
  await openVolumes(page)
  await link(page, "Networks").click()
  await slowly(page).toHaveURL(/\/docker\/networks$/)
  list.status = 403
  list.says = { code: "forbidden", message: "Not allowed" }
  await link(page, "Volumes").click()
  await expect(page.getByText("Not allowed").first()).toBeVisible()
  await expect(page.getByText(VOLUMES[0].name, { exact: true })).toHaveCount(0)

  // And they stay away: nothing is drawn from before the refusal again.
  await link(page, "Networks").click()
  await slowly(page).toHaveURL(/\/docker\/networks$/)
  list.hold()
  await link(page, "Volumes").click()
  await slowly(page).toHaveURL(/\/docker\/volumes$/)
  await expect(bones(page).first()).toBeVisible()
  await expect(page.getByText(VOLUMES[0].name, { exact: true })).toHaveCount(0)
})

test("a role that was lowered since is drawn nothing it was shown before", async ({ page }) => {
  const { list } = await mockList(page)
  let places = 0
  await page.route("**/api/v1/files/places", (route) => {
    places++
    return json(route, { colours: {}, bookmarks: [] })
  })
  await openVolumes(page)
  await slowly.poll(() => places).toBe(1)
  await link(page, "Networks").click()
  await slowly(page).toHaveURL(/\/docker\/networks$/)

  const session = await page.evaluate(() => fetch("/api/v1/auth/session").then((res) => res.json()))
  let asked = 0
  await page.route("**/api/v1/auth/session", (route) => {
    asked++
    return json(route, {
      ...session,
      capabilities: ["read"],
      user: { ...session.user, role: "readonly" },
    })
  })
  // A request that was refused as signed out has the shell ask who is signed in.
  await page.evaluate(() => window.dispatchEvent(new Event("jd:authentication-lost")))
  await expect.poll(() => asked).toBe(1)
  // SavedFolderColours owns this zero-interval shared poll for the lifetime of the shell.
  await slowly.poll(() => places).toBe(2)
  list.hold()
  await link(page, "Volumes").click()
  await slowly(page).toHaveURL(/\/docker\/volumes$/)
  await expect(bones(page).first()).toBeVisible()
  await expect(page.getByText(VOLUMES[0].name, { exact: true })).toHaveCount(0)
})

const nextAccount = {
  ...user,
  capabilities: ["read"],
  user: { ...user.user, id: 2, role: "readonly", username: "second", displayName: "Second" },
}

async function changeSessionElsewhere(page: Page) {
  await page.evaluate((name) => {
    const channel = new BroadcastChannel(name)
    channel.postMessage({ forgotten: true })
    channel.close()
  }, ANSWERS_CHANNEL)
}

test("a Hub sign-in hides the previous account until a fresh session and page answer arrive", async ({
  page,
}) => {
  const { list } = await mockList(page)
  await page.goto("/docker/volumes")
  await slowly(row(page, VOLUMES[0].name)).toBeVisible()
  const session = Promise.withResolvers<void>()
  let asked = 0
  await page.route("**/api/v1/auth/session", async (route) => {
    asked++
    await session.promise
    await json(route, nextAccount)
  })
  const answer = list.hold()
  list.volumes = VOLUMES.slice(1)
  await changeSessionElsewhere(page)
  await slowly.poll(() => asked).toBe(1)
  await expect(row(page, VOLUMES[0].name)).toHaveCount(0)
  await expect(page.getByRole("button", { name: /account menu$/ })).toHaveCount(0)
  session.resolve()
  await slowly(page.getByRole("button", { name: /^Second, .*account menu$/ })).toBeVisible()
  await slowly(bones(page).first()).toBeVisible()
  await expect(row(page, VOLUMES[0].name)).toHaveCount(0)
  answer()
  await slowly(row(page, VOLUMES[1].name)).toBeVisible()
  expect(asked).toBe(1)
})

test("signing out elsewhere clears the workspace without carrying its address into login", async ({
  page,
}) => {
  await mockList(page)
  await page.goto("/docker/volumes")
  await slowly(row(page, VOLUMES[0].name)).toBeVisible()
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { error: { code: "unauthorized", message: "Sign in" } }, 401),
  )
  await changeSessionElsewhere(page)
  await slowly(page).toHaveURL(/\/login$/)
  await expect(page.getByLabel("Username")).toBeVisible()
  await expect(row(page, VOLUMES[0].name)).toHaveCount(0)
})

test("signing out forgets what the last account was shown", async ({ page }) => {
  const { list } = await mockList(page)
  await page.route("**/api/v1/auth/logout", (route) => json(route, {}))
  await openVolumes(page)
  await link(page, "Networks").click()
  await slowly(page).toHaveURL(/\/docker\/networks$/)
  await page.getByRole("button", { name: /account menu$/ }).click()
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click()
  await slowly(page).toHaveURL(/\/login/)

  // The same tab and the same JavaScript, signed in again.
  const session = await page.evaluate(() => fetch("/api/v1/auth/session").then((res) => res.json()))
  await page.route("**/api/v1/auth/login", (route) =>
    json(route, { ...session, user: { ...session.user, id: 2, username: "second" } }),
  )
  const answer = list.hold()
  list.volumes = VOLUMES.slice(1)
  await page.getByLabel("Username").fill("second")
  await page.getByLabel("Password", { exact: true }).fill("correct horse battery staple")
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(
    link(page, "Docker")
      .or(page.getByRole("link", { name: "Docker" }))
      .first(),
  ).toBeVisible()
  await open(page, "/docker/volumes")
  await slowly(page).toHaveURL(/\/docker\/volumes$/)
  await expect(bones(page).first()).toBeVisible()
  await expect(page.getByText(VOLUMES[0].name, { exact: true })).toHaveCount(0)
  answer()
  await expect(row(page, VOLUMES[1].name)).toBeVisible()
})

test("a skeleton takes its place at once and is seen only once the wait has lasted", async ({
  page,
}) => {
  const { list } = await mockList(page)
  await page.goto("/docker/networks")
  await slowly(link(page, "Volumes")).toBeVisible()
  // Sampled in the page, frame by frame: a grey flash is over before a locator looks.
  await page.evaluate(() => {
    const first: { pressed?: number; stood?: number; seen?: number } = {}
    Object.assign(window, { first })
    document.addEventListener("click", () => (first.pressed = performance.now()), true)
    const look = () => {
      const bones = document.querySelectorAll("[data-workspace-shell-scroll] [data-slot=skeleton]")
      if (bones.length > 0) first.stood ??= performance.now()
      if ([...bones].some((bone) => bone.checkVisibility({ opacityProperty: true })))
        first.seen ??= performance.now()
      requestAnimationFrame(look)
    }
    look()
  })
  const answer = list.hold()
  await link(page, "Volumes").click()
  await page.waitForFunction(
    () => (window as unknown as { first: { seen?: number } }).first.seen !== undefined,
  )
  const { pressed, stood, seen } = await page.evaluate(
    () => (window as unknown as { first: { pressed: number; stood: number; seen: number } }).first,
  )
  expect(seen).toBeGreaterThan(stood)
  // The wait counts from when React begins to draw the page, and a busy machine needs a good part
  // of it to get that done. The press comes before both; a frame less, as both are looked at once a
  // frame.
  expect(seen - pressed).toBeGreaterThan(GRACE_MS - 20)
  answer()
  await slowly(row(page, VOLUMES[0].name)).toBeVisible()
})

test("nothing is removed on a picture from before, until the server has said it still stands", async ({
  page,
}) => {
  const { list } = await mockList(page)
  await openVolumes(page)
  await link(page, "Networks").click()
  await slowly(page).toHaveURL(/\/docker\/networks$/)

  // Ten minutes later, on a server that takes its time.
  await page.clock.setFixedTime(Date.now() + 10 * 60_000)
  const answer = list.hold()
  await link(page, "Volumes").click()
  // Looked at frame by frame in the page: on a slow machine the wait is over before a locator looks.
  await page.evaluate(() => {
    const seen: { drawn?: number; free?: number } = {}
    Object.assign(window, { delete: seen })
    const look = () => {
      const button = document.querySelector<HTMLButtonElement>(
        "[role=dialog] button[data-variant=destructive]",
      )
      if (button) seen.drawn ??= performance.now()
      if (button && !button.disabled) seen.free ??= performance.now()
      if (seen.free === undefined) requestAnimationFrame(look)
    }
    look()
  })
  await page
    .locator('[data-slot=volume-list] [data-workspace-item="scratch"]')
    .getByRole("button", { name: "Remove", exact: true })
    .click()
  const remove = page
    .getByRole("dialog", { name: "Delete volume" })
    .getByRole("button", { name: "Delete" })
  await expect(remove).toBeVisible()
  // The page says what it stands on once that has lasted.
  await slowly(page.getByText("Waiting for the server")).toBeVisible()
  answer()
  await expect(remove).toBeEnabled()
  await expect(page.getByText("Waiting for the server")).toHaveCount(0)
  // From its first frame, for as long as a dialog waits for a server that says nothing.
  const { drawn, free } = await page.evaluate(
    () => (window as unknown as { delete: { drawn: number; free: number } }).delete,
  )
  expect(free - drawn).toBeGreaterThan(500)
})

test("a server that does not answer is said to, and nothing is removed until it has", async ({
  page,
}) => {
  const { list } = await mockList(page)
  await openVolumes(page)
  await link(page, "Networks").click()
  await slowly(page).toHaveURL(/\/docker\/networks$/)

  await page.clock.setFixedTime(Date.now() + 10 * 60_000)
  list.status = 502
  await link(page, "Volumes").click()
  // The rows stay: they are the last there was. That they are old, and why, is said at once.
  await slowly(page.getByText("Not updating", { exact: true }).first()).toBeVisible()
  await expect(page.getByText(READ_TEN_MINUTES_AGO)).toContainText(
    "The server did not answer (status 502). Some of this page",
  )
  await expect(row(page, VOLUMES[0].name)).toBeVisible()
  await page
    .locator('[data-slot=volume-list] [data-workspace-item="scratch"]')
    .getByRole("button", { name: "Remove", exact: true })
    .click()
  const dialog = page.getByRole("dialog", { name: "Delete volume" })
  const remove = dialog.getByRole("button", { name: "Delete" })
  await expect(remove).toBeVisible()
  // Longer than a confirmation waits for a server that is only slow.
  await page.waitForTimeout(WAIT_AT_MOST_MS + 1000)
  await expect(remove).toBeDisabled()
  await expect(dialog).toContainText("The server has not answered since this page was opened")

  // The server is back, and who has the question open need not wait for the next round of a read
  // that is made every half a minute.
  const answer = list.hold()
  list.status = 200
  const again = dialog.getByRole("button", { name: /^(Try again|Asking…)$/ })
  await again.press("Enter")
  await expect(again).toHaveText("Asking…")
  await expect(again).toBeFocused()
  await expect(remove).toBeDisabled()
  answer()
  await slowly(remove).toBeEnabled()
  await expect(again).toHaveCount(0)
  // The button that was pressed has gone, and the keyboard is still in the question.
  expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  await expect(page.getByText("Not updating", { exact: true })).toHaveCount(0)
})

test("the notice of a silent server is in nobody's way, and asks again when it is told to", async ({
  page,
}) => {
  const { list } = await mockList(page)
  await openVolumes(page)
  await link(page, "Networks").click()
  await slowly(page).toHaveURL(/\/docker\/networks$/)
  list.status = 502
  await link(page, "Volumes").click()
  const notice = page.locator("[data-sonner-toast]").filter({ hasText: "Not updating" })
  await slowly(notice).toBeInViewport({ ratio: 1 })

  // It comes unasked, over the last rows' buttons. A hand on its way to one of those as it arrives
  // was not meant for it, so its first moment lets a press through. Held at two moments of that.
  const takesPress = (at: number) =>
    notice.evaluate((toast: HTMLElement, at) => {
      toast.style.animation = "none"
      void toast.offsetWidth
      toast.style.animation = ""
      const arriving = toast.getAnimations().find((one) => one instanceof CSSAnimation)
      if (!arriving) return true
      arriving.pause()
      arriving.currentTime = at
      const { left, top, width, height } = toast.getBoundingClientRect()
      return toast.contains(document.elementFromPoint(left + width / 2, top + height / 2))
    }, at)
  expect(await takesPress(500)).toBe(false)
  expect(await takesPress(700)).toBe(true)

  // It stays for as long as the server is silent. The last row can be scrolled clear of it.
  const last = page.locator("[data-slot=volume-list] [data-workspace-item]").last()
  await last.getByRole("button").last().click({ trial: true })

  const answer = list.hold()
  list.status = 200
  const again = notice.getByRole("button", { name: /^(Try again|Asking…)$/ })
  await again.press("Enter")
  await expect(again).toHaveText("Asking…")
  await expect(again).toBeFocused()
  answer()
  await slowly(notice).toHaveCount(0)
  await expect(last).toBeVisible()
})

test("a server that says how long to wait is asked again then, and a press says so", async ({
  page,
}) => {
  const { list } = await mockList(page)
  await openVolumes(page)
  await link(page, "Networks").click()
  await slowly(page).toHaveURL(/\/docker\/networks$/)
  const now = Date.now()
  await page.clock.setFixedTime(now)
  Object.assign(list, { status: 429, wait: 90 })
  await link(page, "Volumes").click()
  const notice = page.locator("[data-sonner-toast]").filter({ hasText: "Not updating" })
  await slowly(notice).toBeInViewport({ ratio: 1 })

  // All that waits has been told when to come back, so a press would ask for nothing.
  const again = notice.getByRole("button", { name: /^(Try again|Asking…)/ })
  await expect(again).toContainText("Try again in 1m 30s")
  const asked = list.asked
  await again.press("Enter")
  await page.clock.setFixedTime(now + 60_000)
  await expect(again).toContainText("Try again in 30s")
  await expect(again).toBeFocused()
  expect(list.asked).toBe(asked)

  // That time is over, and who still has the button asks at once.
  await page.clock.setFixedTime(now + 91_000)
  await expect(again).toHaveText("Try again")
  list.status = 200
  await again.press("Enter")
  await slowly(notice).toHaveCount(0)
  expect(list.asked).toBe(asked + 1)
})

test("a question waits for the read it rests on, and one that sends nothing for none", async ({
  page,
}) => {
  await mockGroups(page)
  const actions = page.getByRole("button", { name: "Actions for providers" })
  await page.goto("/network/egress")
  await slowly(actions).toBeVisible()
  await leave(page)
  // The page reads six things, and one of them cannot be read.
  ;(await holdRead(page, "/firewall/", {}, 502))()
  await open(page, "/network/egress")
  await slowly(page.getByText("Not updating", { exact: true }).first()).toBeVisible()

  await page.getByRole("button", { name: "New group" }).click()
  const form = page.getByRole("dialog", { name: "New egress group" })
  await form.locator("#egress-name").fill("edge-routes")
  await form.getByRole("button", { name: "Cancel", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Discard changes?" })
    .getByRole("button", { name: "Discard", exact: true })
    .click({ timeout: 2000 })
  await expect(form).toHaveCount(0)

  // Whether the group is switched off rests on the groups, which were read.
  await actions.click()
  await page.getByRole("menuitem", { name: "Disable", exact: true }).click()
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Disable", exact: true }),
  ).toBeEnabled({ timeout: 2000 })
})

test("an outage the dashboard names takes the place of the old rows, and nothing waits for it", async ({
  page,
}) => {
  const { list } = await mockList(page)
  await openVolumes(page)
  await link(page, "Networks").click()
  await slowly(page).toHaveURL(/\/docker\/networks$/)

  await page.clock.setFixedTime(Date.now() + 10 * 60_000)
  list.status = 503
  list.says = { code: "docker_unavailable", message: "Docker is not reachable" }
  await link(page, "Volumes").click()
  await slowly(page.getByText("Docker is not answering", { exact: true })).toBeVisible()
  await expect(page.getByText(VOLUMES[0].name, { exact: true })).toHaveCount(0)
  // A confirmation waits for as long as this is said.
  await expect(page.getByText("Not updating", { exact: true })).toHaveCount(0)
})

test("a daemon that was stopped the last time is not called unreachable before it has been asked", async ({
  page,
}) => {
  await mockList(page)
  let available = false
  let held = Promise.resolve()
  await page.route("**/api/v1/docker/ping", async (route) => {
    await held
    await json(route, available ? { available } : { available, error: "connection refused" })
  })
  const unreachable = page.getByText(/^Docker is (not answering|stopped|not installed)/)
  await page.goto("/docker/volumes")
  await slowly(unreachable.first()).toBeVisible()
  await open(page, "/account/sessions")
  await slowly(page).toHaveURL(/\/account\/sessions$/)
  await page.waitForTimeout(FRESH_MS)

  available = true
  let answer = () => {}
  held = new Promise((done) => (answer = done))
  await open(page, "/docker/volumes")
  await slowly(row(page, VOLUMES[0].name)).toBeVisible()
  await expect(unreachable).toHaveCount(0)
  answer()
  await expect(row(page, VOLUMES[0].name)).toBeVisible()
  await expect(unreachable).toHaveCount(0)
})

test("a page's data is on its way before its link has been pressed", async ({ page }) => {
  await mockNetworks(page)
  await page.route(LIST, (route) => json(route, VOLUMES))
  const answer = await holdRead(page, "/docker/networks/", NETWORKS)
  let asked = 0
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/docker/networks/") asked++
  })
  await page.goto("/docker/volumes")
  await slowly(row(page, VOLUMES[0].name)).toBeVisible()
  expect(asked).toBe(0)
  await link(page, "Networks").hover()
  await slowly.poll(() => asked).toBe(1)
  await link(page, "Networks").click()
  await slowly(bones(page).first()).toBeVisible()
  // The page is open and asking, and waits for the answer that was already coming.
  answer()
  await slowly(page.getByRole("link", { name: "old-staging", exact: true })).toBeVisible()
  expect(asked).toBe(1)
})

test("hovering over Volumes leaves disk accounting for the visit", async ({ page }) => {
  const { list } = await mockList(page)
  await page.goto("/docker/networks")
  await slowly(link(page, "Volumes")).toBeVisible()
  expect(list.asked).toBe(0)
  const answer = list.hold()
  await link(page, "Volumes").hover()
  await page.waitForTimeout(REST_MS + 150)
  expect(list.asked).toBe(0)
  await link(page, "Volumes").click()
  await slowly.poll(() => list.asked).toBe(1)
  await slowly(bones(page).first()).toBeVisible()
  answer()
  await expect(row(page, VOLUMES[0].name)).toBeVisible()
  expect(list.asked).toBe(1)
})

test("a page that is loaded asks for its data together with the session", async ({ page }) => {
  const { list } = await mockList(page)
  let answer = () => {}
  const held = new Promise<void>((done) => (answer = done))
  await page.route("**/api/v1/auth/session", async (route) => {
    await held
    await route.fallback()
  })
  const asked = page.waitForRequest((request) => request.url().endsWith("/docker/volumes/"))
  await page.goto("/docker/volumes")
  // Nobody is known to be signed in yet, and the list is on its way.
  await asked
  // However late the page itself is, what was asked for it is its first answer.
  await page.waitForTimeout(FRESH_MS + 500)
  answer()
  await slowly(row(page, VOLUMES[0].name)).toBeVisible()
  expect(list.asked).toBe(1)
})

test("a preload that arrived before hydration belongs only to its original session attempt", async ({
  page,
}) => {
  await mockVolumes(page)
  const preloaded = Promise.withResolvers<void>()
  const current = Promise.withResolvers<void>()
  let sessions = 0
  let reads = 0
  await page.route("**/api/v1/auth/session", (route) =>
    ++sessions === 1
      ? route.fulfill({ status: 502, body: "Bad Gateway" })
      : json(route, nextAccount),
  )
  await page.route(LIST, async (route) => {
    if (++reads === 1) {
      await json(route, VOLUMES)
      preloaded.resolve()
      return
    }
    await current.promise
    await json(route, VOLUMES.slice(1))
  })
  // Hold the app's code until the original document has already received the privileged list.
  await page.route("**/_next/static/**/*.js", async (route) => {
    await preloaded.promise
    await route.continue()
  })
  await page.goto("/docker/volumes")
  await slowly.poll(() => reads).toBe(2)
  await expect(page.getByRole("button", { name: /^Second, .*account menu$/ })).toBeVisible()
  await expect(row(page, VOLUMES[0].name)).toHaveCount(0)
  current.resolve()
  await slowly(row(page, VOLUMES[1].name)).toBeVisible()
  expect(sessions).toBe(2)
})

/** Whether a page is the one a line of the list is about. */
const fits = (listed: string, path: string) => {
  const [parts, own] = [listed.split("/"), path.split(/[?#]/)[0].split("/")]
  return (
    parts.length === own.length &&
    parts.every((part, i) =>
      part === ":id" ? /^\d+$/.test(own[i]) : part.startsWith(":") || part === own[i],
    )
  )
}

/**
 * `lib/read-ahead-pages.ts` says what each page asks for first, and nothing in the code holds the
 * two together. A line that has gone out of date is a request sent for nothing each time a hand
 * passes over a link, so each page is opened here, without a hand, and its requests looked at.
 */
test.describe("a listed page asks for what is listed for it", () => {
  for (const [listed] of READS) {
    const one = PAGES.find(({ path }) => readsOf(path, () => true).length > 0 && fits(listed, path))
    test(listed, async ({ page }) => {
      if (!one) throw new Error(`scripts/page-loads-pages.ts has no page for ${listed}`)
      const asked = new Set<string>()
      page.on("request", (request) => {
        const url = new URL(request.url())
        asked.add(url.pathname.replace(/^\/api\/v1/, "") + url.search)
      })
      await one.mock(page)
      await page.goto("/account/sessions")
      await page.waitForFunction(() => "next" in window)
      await slowly(page.locator("[data-slot=page]").first()).toBeVisible()
      asked.clear()
      await open(page, one.path)
      await slowly
        .poll(() => readsOf(one.path, () => true).filter((r) => !asked.has(r)))
        .toEqual([])
    })
  }
})

/** Another tab of the same browser changes something, as it says when it does. */
async function changeElsewhere(page: Page) {
  await page.evaluate(() => {
    const channel = new BroadcastChannel("jd.answers")
    channel.postMessage({ changed: "/docker/networks/prune" })
    channel.close()
  })
}
