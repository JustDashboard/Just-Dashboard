import { expect, test, type Page } from "@playwright/test"
import { choosePageView } from "./page-views"
import {
  CONTAINERS,
  VOLUMES,
  mockVolumes,
  mountLike,
  volumeLike,
  volumesAt,
} from "./docker-volumes-fixture"
import { expectPressBox } from "./press-box"
import { risen } from "./risen"
import { expectTextFits } from "./text-fit"
import { expectInventoryFacts, expectInventoryFilters } from "./docker-inventory"
import { nextRound } from "./instant-fixture"

/**
 * /docker/volumes as the list it is since 10 Dec 2026, drawn as the
 * Containers page is: no band over it and no frame round it, its heading held
 * to the top of the sheet, each volume named with whose it is, the reclaim
 * the list's own verb at the toolbar's end, and volumes nothing mounts chosen
 * and deleted together. The fixture is a self-hosting server with sixteen
 * volumes, a stack taken down among them; `docker-volume-page.spec.ts` is the
 * page a row opens.
 */

const rows = (page: Page) => page.locator("[data-slot=volume-list] [data-workspace-item]")
const row = (page: Page, name: string) =>
  page.locator(`[data-slot=volume-list] [data-workspace-item="${name}"]`)
const chips = (page: Page) => page.getByRole("group", { name: "Filters" })
const bar = (page: Page) => page.getByRole("region", { name: "Chosen volumes" })
const reclaim = (page: Page) => page.locator("[data-slot=volume-reclaim]")

/** Opens the page and waits for the volumes to land, past the layout's own Docker check. */
async function open(page: Page, width = 1440, height = 1000) {
  await page.setViewportSize({ width, height })
  await page.goto("/docker/volumes")
  await expect(rows(page).first()).toBeVisible({ timeout: 20_000 })
}

test.describe("narrow volume inventory", () => {
  test.use({ viewport: { width: 320, height: 760 }, hasTouch: true })
  test("enlarged text keeps volume names and backup warnings whole", async ({ page }) => {
    await mockVolumes(page)
    await open(page, 320, 840)
    const volume = row(page, "minio-data")
    const name = volume.getByRole("link", { name: "minio-data", exact: true })
    const owner = volume.getByRole("button", { name: /only the volumes minio holds/ })
    const menu = volume.getByRole("button", { name: "More actions for minio-data" })
    await expect(volume.getByText("backup paused")).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    for (const scale of [150, 200]) {
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}%`
      }, scale)
      // A phone's body is 15px.
      await expect(name).toHaveCSS("font-size", `${(15 * scale) / 100}px`)
      await volume.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
      for (const control of [name, owner, menu]) await expectPressBox(control)
      await expectTextFits(name)
      for (const label of ["in use", "backup paused", "14.2 GB"]) {
        await expectTextFits(volume.getByText(label, { exact: true }))
      }
      const long = row(page, "monitoring_prometheus")
      await long.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
      await expectTextFits(long.getByRole("link", { name: "monitoring_prometheus" }))
      const cut = await rows(page).evaluateAll((items) =>
        items
          .filter((item) => item.scrollWidth > item.clientWidth + 1)
          .map((item) => item.getAttribute("data-workspace-name")),
      )
      expect(cut).toEqual([])
    }
  })

  test("the facts use the whole row and both filters are within reach", async ({ page }) => {
    await mockVolumes(page)
    await page.goto("/docker/volumes")
    const items = page.locator("[data-slot=volume-list] [data-workspace-item]")
    await expect(items).toHaveCount(VOLUMES.length)
    await expectInventoryFacts(items)
    await expectInventoryFilters(
      items,
      "All volumes",
      "Holder: every holder",
      "No current backup",
      10,
    )
  })
})

test("the page is the list: no band over it, no frame round it", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  await expect(rows(page)).toHaveCount(VOLUMES.length)
  await expect(page.locator("[data-slot=bar-reading]")).toHaveCount(0)
  await expect(page.locator("[data-slot=volume-band]")).toHaveCount(0)
  await expect(page.locator("[data-slot=panel][data-framed]")).toHaveCount(0)
  await expect(page.getByRole("table", { name: "Volumes" })).toBeVisible()
  for (const name of ["Volume", "Mounted by", "State", "Size"]) {
    await expect(page.getByRole("columnheader", { name, exact: true })).toBeVisible()
  }
  // Below 2xl there is no room for when each was made.
  await expect(page.getByRole("columnheader", { name: "Created" })).toBeHidden()

  // It opens on the identity line, laid out as a project's header.
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity).toHaveAttribute("data-layout", "project")
  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
  await expect(identity.getByText("29.8.0")).toBeVisible()
  await expect(identity.getByText("16 volumes")).toBeVisible()
  await expect(identity.getByText("31.4 GB stored")).toBeVisible()
  await expect(identity.getByText("11 mounted")).toBeVisible()
  // Of the 14 a backup here can take: the CIFS share and rclone's volume are
  // kept where none reaches, and are not counted as short of one.
  await expect(identity.getByText("4 of 14 backups current")).toBeVisible()
  await expect(identity.getByText("4 volumes a prune would delete")).toBeVisible()
  await expect(identity.getByRole("button", { name: "Create volume" })).toBeVisible()

  // Largest first, and the reclaim at the toolbar's end with what it frees.
  await expect(rows(page).first()).toHaveAttribute("data-workspace-item", "minio-data")
  await expect(reclaim(page)).toHaveText("Reclaim 2.9 GB")
})

test("the heading holds to the top of the sheet as the list scrolls", async ({ page }) => {
  await mockVolumes(page)
  await open(page, 1440, 420)

  const sheet = page.locator("[data-workspace-shell-scroll]")
  await sheet.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
  const heading = page.getByRole("columnheader", { name: "Volume", exact: true })
  const top = await sheet.evaluate((el) => el.getBoundingClientRect().top)
  const offset = async () => Math.round((await heading.boundingBox())!.y - top)
  await expect.poll(offset).toBeGreaterThanOrEqual(0)
  expect(await offset()).toBeLessThan(12)
})

/**
 * The page used to call a stopped container's volume one a prune would
 * delete. The daemon counts that mount and its prune keeps the volume; what a
 * prune takes is a volume nothing mounts, as a stack taken down leaves.
 */
test("a stopped container's volume is held, and a stack taken down is what Reclaim takes", async ({
  page,
}) => {
  const mocks = await mockVolumes(page)
  await open(page)

  const n8n = row(page, "n8n_data")
  await expect(n8n.getByText("stopped", { exact: true })).toBeVisible()
  await expect(n8n.getByText(/prune/)).toHaveCount(0)
  await expect(
    n8n.getByRole("button", { name: /^Remove — mounted by 1 container$/ }),
  ).toBeDisabled()

  const left = row(page, "nextcloud_db")
  await expect(left.getByText("nextcloud is down")).toBeVisible()
  await expect(left.getByText("prune deletes it")).toBeVisible()

  // A plugin volume nothing mounts would not be taken either — but this one is mounted.
  await expect(row(page, "jellyfin-media").getByText("not measurable")).toBeVisible()
  await expect(row(page, "scratch").getByText("empty", { exact: true })).toBeVisible()

  await reclaim(page).click()
  const dialog = page.getByRole("dialog", { name: "Reclaim 2.9 GB" })
  await expect(dialog.getByText("Deletes 4 volumes and the 2.9 GB in them")).toBeVisible()
  const listed = dialog.getByRole("listitem")
  await expect(listed).toHaveCount(4)
  for (const name of ["nextcloud_db", "nextcloud_html", "scratch"]) {
    await expect(listed.filter({ hasText: name })).toHaveCount(1)
  }
  await expect(listed.filter({ hasText: "n8n_data" })).toHaveCount(0)
  await dialog.getByRole("button", { name: "Reclaim" }).click()
  await expect.poll(() => mocks.calls).toContain("POST /docker/volumes/prune")
  await expect(page.getByText("Deleted 4 volumes, reclaimed 2.9 GB")).toBeVisible()
  await expect(rows(page)).toHaveCount(VOLUMES.length - 4)
  await expect(page.getByText("A prune would delete nothing", { exact: true })).toBeVisible()
  // Nothing left to reclaim, so the verb has gone and no row is marked.
  await expect(reclaim(page)).toHaveCount(0)
  await expect(page.locator("[data-reclaimable]")).toHaveCount(0)
})

test("Reclaim refuses a new volume under a name already in the question", async ({ page }) => {
  const before = volumeLike("archive", { created: 8, size: 1024 })
  const { calls } = await mockVolumes(page, { volumes: [before] })
  await open(page)
  await reclaim(page).click()
  const question = page.getByRole("dialog", { name: /^Reclaim/ })
  const remove = question.getByRole("button", { name: "Reclaim" })
  await expect(question).toContainText("archive")
  await expect(remove).toBeEnabled()
  await page.route("**/api/v1/docker/volumes/", (route) =>
    route.fulfill({ json: [volumeLike("archive", { created: 1, size: 1024 })] }),
  )
  await remove.click()
  await expect(question).toContainText("The unused volumes changed")
  await expect(remove).toBeDisabled()
  expect(calls).not.toContain("POST /docker/volumes/prune")
})

test("pointing at Reclaim marks the rows it would take, and only those", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  const marked = page.locator("[data-slot=volume-list] [data-workspace-item].bg-wash-warning")
  await expect(marked).toHaveCount(0)
  await reclaim(page).hover()
  await expect(marked).toHaveCount(4)
  const names = await marked.evaluateAll((all) =>
    all.map((each) => each.getAttribute("data-workspace-item")).sort(),
  )
  // The CIFS volume nothing mounts is not one: a prune leaves it alone.
  expect(names).not.toContain("nas-backups")
  expect(names).toContain("nextcloud_db")
  await page.mouse.move(5, 5)
  await expect(marked).toHaveCount(0)

  // The keyboard marks them too: Tab back to it from past the list's first control.
  await page.getByLabel("Find volumes").focus()
  for (let step = 0; step < 6; step++) {
    await page.keyboard.press("Tab")
    if (await reclaim(page).evaluate((el) => el === document.activeElement)) break
  }
  await expect(reclaim(page)).toBeFocused()
  await expect(marked).toHaveCount(4)
  await page.keyboard.press("Shift+Tab")
  await expect(marked).toHaveCount(0)
})

/**
 * The marks go with the button. Taken away under the pointer (a read that
 * left nothing to reclaim) it hears no leave, and the marks stayed on the
 * next rows a prune would take with nothing pointed at.
 */
test("Reclaim's marks go when the button does, under the pointer", async ({ page }) => {
  await mockVolumes(page)
  await open(page)
  const marked = page.locator("[data-slot=volume-list] [data-workspace-item].bg-wash-warning")

  await reclaim(page).hover()
  await expect(marked).toHaveCount(4)
  const mountedBy = [{ id: "x", name: "x", state: "running", destination: "/x", readOnly: false }]
  let answer: unknown = VOLUMES.map((v) => ({
    ...v,
    options: undefined,
    usedBy: v.usedBy.length > 0 ? v.usedBy : mountedBy,
  }))
  await page.route("**/api/v1/docker/volumes/", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(answer),
        })
      : route.fallback(),
  )
  await page.keyboard.press("F5")
  await expect(reclaim(page)).toHaveCount(0)
  await page.mouse.move(700, 600)
  answer = VOLUMES.map((v) => ({ ...v, options: undefined }))
  await page.keyboard.press("F5")
  await expect(reclaim(page)).toHaveCount(1)
  await expect(page.locator("[data-slot=volume-list] [data-reclaimable]")).toHaveCount(4)
  await expect(marked).toHaveCount(0)
})

test("the volume, holder and each mount have a full mouse target", async ({ page }) => {
  await mockVolumes(page)
  await open(page)
  const volume = row(page, "minio-data")
  await expectPressBox(volume.getByRole("link", { name: "minio-data", exact: true }), 24)
  await expectPressBox(volume.getByRole("button", { name: /only the volumes minio holds/ }), 24)
  const shared = row(page, "shop_uploads")
  await expectPressBox(shared.getByRole("link", { name: "shop-web-1" }), 24)
  await expectPressBox(shared.getByRole("link", { name: "shop-worker-1" }), 24)
})

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true })

  for (const [width, height] of [
    [390, 844],
    [844, 390],
    [1440, 900],
  ]) {
    test(`volume and holder have separate touch targets at ${width}px`, async ({ page }) => {
      const { release, ghost } = await holdVolumes(page, width, height)
      const before = await ghost.evaluate((el) => el.getBoundingClientRect().height)
      release()
      await expect(rows(page)).toHaveCount(VOLUMES.length)
      await risen(page)
      expect(
        await rows(page).evaluateAll((all) => [
          ...new Set(all.map((el) => el.getBoundingClientRect().height)),
        ]),
      ).toEqual([before])
      if (width >= 1280) {
        const shared = row(page, "shop_uploads")
        await shared.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
        await expectPressBox(shared.getByRole("link", { name: "shop-web-1" }))
        await expectPressBox(shared.getByRole("link", { name: "shop-worker-1" }))
      }
      const volume = row(page, "minio-data")
      await volume.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
      const name = volume.getByRole("link", { name: "minio-data", exact: true })
      const holder = volume.getByRole("button", { name: /only the volumes minio holds/ })
      await expectPressBox(name)
      await expectPressBox(holder)
      await holder.tap({ position: { x: 12, y: 2 } })
      await expect(rows(page)).toHaveCount(1)
      await expect(name).toBeVisible()
      await expect(page).toHaveURL(/\/docker\/volumes(?:\?|$)/)
    })
  }

  test("backup coverage is a tap away without scrolling across a phone", async ({ page }) => {
    const mocks = await mockVolumes(page)
    await open(page, 390, 844)
    const filters = chips(page).getByRole("button", { name: /^Filters/ })
    await expect(filters).toBeInViewport()
    await filters.tap()
    await page.getByRole("menuitemradio", { name: /^No current backup/ }).tap()
    await expect(filters).toContainText("No current backup")
    await expect(rows(page)).toHaveCount(10)
    await expect(row(page, "nas-backups")).toHaveCount(0)
    await expect(row(page, "jellyfin-media")).toHaveCount(0)
    expect(await chips(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await chips(page).getByRole("button", { name: "Clear every filter" }).tap()
    await expect(rows(page)).toHaveCount(VOLUMES.length)
    await reclaim(page).tap()
    const dialog = page.getByRole("dialog", { name: "Reclaim 2.9 GB" })
    await expect(dialog).toContainText("permanently")
    await expect(dialog).toContainText("nextcloud_db")
    expect(mocks.calls.some((call) => call.startsWith("POST /docker/volumes/prune"))).toBe(false)
    await dialog.getByRole("button", { name: "Cancel" }).tap()
  })

  /**
   * A finger has no hover, and the focus a tap and a closed dialog leave on
   * the button is not the keyboard's: the marks stayed over the list until
   * something else was touched.
   */
  test("a tap on Reclaim and a Cancel leave no marks behind", async ({ page }) => {
    await mockVolumes(page)
    await open(page)
    const marked = page.locator("[data-slot=volume-list] [data-workspace-item].bg-wash-warning")

    await reclaim(page).tap()
    const dialog = page.getByRole("dialog", { name: /^Reclaim/ })
    await expect(dialog).toBeVisible()
    await dialog.getByRole("button", { name: "Cancel" }).tap()
    await expect(dialog).toHaveCount(0)
    await expect(reclaim(page)).toBeFocused()
    await expect(marked).toHaveCount(0)
  })
})

test("a volume holder keeps its name beside a large reading or above it", async ({ page }) => {
  await mockVolumes(page)
  await open(page, 320, 840)
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  await chips(page).getByRole("button", { name: "Holder: every holder" }).click()
  const menu = page.getByRole("menu")
  await expect(menu).toBeInViewport({ ratio: 1 })
  const shop = menu.getByRole("menuitemradio", { name: /^shop/ })
  await shop.scrollIntoViewIfNeeded()
  await expectTextFits(shop.getByText("shop", { exact: true }))
  await expectTextFits(shop.getByText("8.5 GB · 3", { exact: true }))
  await shop.click()
  await expect(rows(page)).toHaveCount(3)
})

test("the verdict, the chips and the holder menu narrow the list, and Escape lets go", async ({
  page,
}) => {
  await mockVolumes(page)
  await open(page)

  // The verdict narrows to exactly what it counts, and is the Reclaimable chip.
  const verdict = page
    .locator("[data-slot=host-identity]")
    .getByRole("button", { name: /^4 volumes a prune would delete\s*, only those volumes$/ })
  await verdict.click()
  await expect(verdict).toHaveAttribute("aria-pressed", "true")
  await expect(rows(page)).toHaveCount(4)
  await expect(row(page, "nas-backups")).toHaveCount(0)
  await expect(chips(page).getByRole("button", { name: /^Reclaimable/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.getByText("4 of 16 shown")).toBeVisible()

  await chips(page)
    .getByRole("button", { name: /^Not mounted/ })
    .click()
  await expect(rows(page)).toHaveCount(5)
  await chips(page)
    .getByRole("button", { name: /^Stopped/ })
    .click()
  await expect(rows(page)).toHaveCount(1)
  await chips(page)
    .getByRole("button", { name: /^No current backup/ })
    .click()
  // The share and rclone's volume are not waiting for a job here.
  await expect(rows(page)).toHaveCount(10)
  await expect(row(page, "nas-backups")).toHaveCount(0)
  await expect(row(page, "jellyfin-media")).toHaveCount(0)
  await expect(row(page, "minio-data").getByText("backup paused")).toBeVisible()
  await chips(page).getByRole("button", { name: "Clear every filter" }).click()
  await expect(rows(page)).toHaveCount(VOLUMES.length)

  // Who holds them, with what each holds.
  await chips(page).getByRole("button", { name: "Holder: every holder" }).click()
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitemradio", { name: /^shop/ })).toContainText("8.5 GB · 3")
  // The anonymous volume, the empty one and the CIFS share.
  await expect(menu.getByRole("menuitemradio", { name: /^Nothing mounts them/ })).toContainText("3")
  await menu.getByRole("menuitemradio", { name: /^shop/ }).click()
  await expect(rows(page)).toHaveCount(3)
  await expect(chips(page).getByRole("button", { name: "Holder: shop" })).toBeVisible()
  await page.getByLabel("Find volumes").focus()
  await page.keyboard.press("Escape")
  await expect(rows(page)).toHaveCount(VOLUMES.length)

  // A holder's name in a row narrows to it too.
  await row(page, "monitoring_grafana")
    .getByRole("button", { name: "monitoring, only the volumes monitoring holds" })
    .click()
  await expect(rows(page)).toHaveCount(2)
})

test("By holder cuts the list by who holds the volumes, the most first", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  await page.getByRole("radio", { name: "By holder" }).click()
  const heads = page.locator("[data-slot=volume-list] [role=row]:not([data-workspace-item])")
  // The heading row, then a head per holder.
  const names = await page
    .locator("[data-slot=volume-list] [role=rowgroup][aria-label]")
    .evaluateAll((all) => all.map((each) => each.getAttribute("aria-label")))
  expect(names.slice(0, 3)).toEqual(["minio", "shop", "monitoring"])
  // Nobody's last, whatever it holds.
  expect(names.at(-1)).toBe("Nothing mounts it")
  await expect(heads.filter({ hasText: "shop" }).first()).toContainText("3 volumes · 8.5 GB")
  await expect(heads.filter({ hasText: "nextcloud" })).toContainText("nothing of it runs")
  // A group's name is a link to the holder's own page: a stack's, or a lone container's.
  await expect(heads.getByRole("link", { name: "shop", exact: true })).toHaveAttribute(
    "href",
    "/docker/stacks/shop",
  )
  await expect(heads.getByRole("link", { name: "minio", exact: true })).toHaveAttribute(
    "href",
    `/docker/containers/${CONTAINERS[6].id}`,
  )
})

test("a deployment's volume is named by its project, alive or taken down", async ({ page }) => {
  await mockVolumes(page, { deployment: true })
  await open(page)

  const live = row(page, "jd-e111_pgdata")
  await expect(live.getByRole("button", { name: /^shop-stack, only the volumes/ })).toBeVisible()
  const down = row(page, "jd-e110_uploads")
  await expect(down.getByRole("button", { name: /^status-page, only the volumes/ })).toBeVisible()
  // What left it is said by that name too, not by its compose project's.
  await expect(down.getByText("status-page is down")).toBeVisible()
  await expect(down.getByText("jd-e110 is down")).toHaveCount(0)
  await chips(page).getByRole("button", { name: "Holder: every holder" }).click()
  const deployments = page.getByRole("menu").getByRole("group", { name: "Deployments" })
  await expect(deployments.getByRole("menuitemradio")).toHaveCount(2)
  await page.keyboard.press("Escape")

  await page.getByRole("radio", { name: "By holder" }).click()
  await expect(page.getByRole("link", { name: "shop-stack", exact: true })).toHaveAttribute(
    "href",
    "/deploy/11",
  )

  // The reclaim's confirmation names it the same way.
  await reclaim(page).click()
  const confirm = page.getByRole("dialog", { name: /^Reclaim/ })
  await expect(confirm.getByRole("listitem").filter({ hasText: "jd-e110_uploads" })).toContainText(
    "status-page",
  )
})

/**
 * Whose a volume is comes from the containers socket. The dashboard run under
 * another compose project's name is the dashboard only once that socket has
 * said so; a remembered holder dropped before then showed every volume and
 * narrowed a moment later.
 */
test("a remembered holder waits for the containers to say whose each volume is", async ({
  page,
}) => {
  const mocks = await mockVolumes(page, { dashboard: true })
  await open(page)
  await expect(
    row(page, "panel_data").getByRole("button", { name: /^Just Dashboard, only the volumes/ }),
  ).toBeVisible()
  await chips(page).getByRole("button", { name: "Holder: every holder" }).click()
  await page
    .getByRole("menu")
    .getByRole("group", { name: "This dashboard" })
    .getByRole("menuitemradio", { name: /Just Dashboard/ })
    .click()
  await expect(rows(page)).toHaveCount(1)

  // Back with the socket open and silent: the list stands in its ghosts.
  mocks.holdFrames = true
  const listed = page.waitForResponse((r) => r.url().endsWith("/api/v1/docker/volumes/"))
  await page.reload()
  await listed
  await expect(page.locator("[data-slot=volume-ghosts]")).toBeVisible()
  // Fixed wait for a non-event: the ghosts are not replaced by rows or an empty list.
  await page.waitForTimeout(500)
  await expect(rows(page)).toHaveCount(0)
  await expect(page.getByText("Nothing matches those filters")).toHaveCount(0)

  mocks.frame(mocks.containers)
  await expect(rows(page)).toHaveCount(1)
  await expect(row(page, "panel_data")).toBeVisible()
  await expect(chips(page).getByRole("button", { name: "Holder: Just Dashboard" })).toBeVisible()
})

/**
 * A holder that has gone since it was chosen is no filter: the list shows
 * every volume, and its holder menu reads every holder, rather than "0 of 16"
 * over an empty list.
 */
test("a holder that has gone is let go of", async ({ page }) => {
  await mockVolumes(page)
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "jd.session.state.entry.docker.volumes.holder",
      JSON.stringify("stack:gone"),
    ),
  )
  await open(page)
  await expect(rows(page)).toHaveCount(VOLUMES.length)
  await expect(chips(page).getByRole("button", { name: "Holder: every holder" })).toBeVisible()
})

async function holdVolumes(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height })
  await mockVolumes(page)
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/docker/volumes/", async (route) => {
    await held
    return route.fallback()
  })
  await page.goto("/docker/volumes")

  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity).toContainText("Reading the volumes…")
  const ghost = page.locator("[data-slot=volume-ghosts] > *").first()
  await expect(ghost).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await risen(page)
  return { release, ghost, identity }
}

for (const width of [1440, 820, 390]) {
  test(`the list waits in its own rows, and lands where they stood, at ${width}px`, async ({
    page,
  }) => {
    const { release, ghost, identity } = await holdVolumes(page, width, 1000)
    const before = { identity: await identity.boundingBox(), row: await ghost.boundingBox() }

    release()
    await expect(rows(page)).toHaveCount(VOLUMES.length)
    await expect(identity.getByText("4 of 14 backups current")).toBeAttached()
    await risen(page)
    expect(await identity.boundingBox()).toEqual(before.identity)
    expect(await rows(page).first().boundingBox()).toEqual(before.row)
  })
}

test("with no volumes the empty state offers the first, and no toolbar stands over nothing", async ({
  page,
}) => {
  await mockVolumes(page, { volumes: [] })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/volumes")

  await expect(page.getByText("No volumes on this server", { exact: true })).toBeVisible()
  await expect(page.locator("[data-slot=list-toolbar]")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Create volume" })).toHaveCount(1)
  // The empty state says there are none; the line over it does not count them too.
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity).toContainText("Docker 29.8.0")
  await expect(identity).not.toContainText("0 volumes")
  await expect(identity).not.toContainText("stored")
})

test("a list Docker could not read says so, with no chip over it to narrow nothing", async ({
  page,
}) => {
  await mockVolumes(page)
  await page.route("**/api/v1/docker/volumes/", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "docker", message: "Cannot reach the daemon" } }),
    }),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/volumes")

  await expect(page.getByText("Could not read the volumes")).toBeVisible({ timeout: 30_000 })
  await expect(chips(page).getByRole("button")).toHaveCount(0)
  await expect(reclaim(page)).toHaveCount(0)
})

test("every column heading orders the list", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  const size = page.getByRole("columnheader", { name: "Size" })
  await expect(size).toHaveAttribute("aria-sort", "descending")
  await page.getByRole("button", { name: "Volume", exact: true }).click()
  await expect(page.getByRole("columnheader", { name: "Volume", exact: true })).toHaveAttribute(
    "aria-sort",
    "ascending",
  )
  // The anonymous volume's hash sorts first, then the rest by name.
  await expect(rows(page).nth(1)).toHaveAttribute("data-workspace-item", "jellyfin-config")
  await page.getByRole("button", { name: "Mounted by", exact: true }).click()
  await expect(rows(page).first()).toHaveAttribute("data-workspace-item", "shop_uploads")
})

test("the containers mounting a volume are named, with their path and access", async ({ page }) => {
  // A worker can have imported the shared coverage report hours earlier.
  await page.clock.setFixedTime(new Date(volumesAt))
  await mockVolumes(page)
  await open(page)

  const uploads = row(page, "shop_uploads")
  await expect(uploads.getByRole("link", { name: "shop-web-1" })).toHaveAttribute(
    "href",
    `/docker/containers/${CONTAINERS[0].id}`,
  )
  await expect(uploads.getByRole("link", { name: "shop-worker-1" })).toBeVisible()
  await expect(uploads.getByText("/app/uploads")).toHaveCount(2)
  await expect(uploads.getByText("ro", { exact: true })).toBeVisible()
  await expect(uploads.getByText("backed up 3h 12m ago", { exact: true })).toBeVisible()
})

test("a container stopping is seen without waiting for the list", async ({ page }) => {
  const mocks = await mockVolumes(page)
  await open(page)

  const pg = row(page, "shop_pgdata")
  await expect(pg.getByText("in use", { exact: true })).toBeVisible()
  mocks.frame(CONTAINERS.map((c) => (c.name === "shop-db-1" ? { ...c, state: "exited" } : c)))
  await expect(pg.getByText("stopped", { exact: true })).toBeVisible()
})

test("a row opens the volume's page, and the address that opened its sheet lands there", async ({
  page,
}) => {
  await mockVolumes(page)
  await open(page)

  await expect(
    row(page, "shop_uploads").getByRole("link", { name: "shop_uploads", exact: true }),
  ).toHaveAttribute("href", "/docker/volumes/shop_uploads")
  // The whole row is the target, not only the name.
  await row(page, "nextcloud_db").getByText("1.9 GB").click()
  await expect(page).toHaveURL(/\/docker\/volumes\/nextcloud_db$/)
  await expect(page.getByRole("region", { name: "About nextcloud_db" })).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)

  await page.goto("/docker/volumes?volume=shop_uploads")
  await expect(page).toHaveURL(/\/docker\/volumes\/shop_uploads$/)
  await expect(page.getByRole("region", { name: "About shop_uploads" })).toBeVisible()
})

/**
 * Every row is one height, whatever it holds: four containers in two lines,
 * a backup or none, so the row under it is where it was whatever lands.
 */
for (const width of [1280, 390]) {
  test(`every row is one height at ${width}px, whatever it holds`, async ({ page }) => {
    const shared = {
      ...VOLUMES[1],
      name: "shared_media",
      labels: {},
      usedBy: ["/media", "/srv/media", "/library", "/mnt/media"].map((destination, i) => ({
        id: CONTAINERS[i].id,
        name: CONTAINERS[i].name,
        state: CONTAINERS[i].state,
        destination,
        readOnly: i > 0,
        stack: CONTAINERS[i].composeStack,
      })),
    }
    await mockVolumes(page, { volumes: [shared, ...VOLUMES], noBackups: width === 390 })
    await open(page, width, 900)
    await expect(rows(page)).toHaveCount(VOLUMES.length + 1)
    await risen(page)

    const boxes = await rows(page).evaluateAll((all) =>
      all.map((r) => {
        const box = r.getBoundingClientRect()
        return { top: Math.round(box.top), height: Math.round(box.height) }
      }),
    )
    expect(new Set(boxes.map((box) => box.height)).size).toBe(1)
    for (let i = 1; i < boxes.length; i++) {
      expect(boxes[i].top - boxes[i - 1].top).toBe(boxes[0].height)
    }
    // On a narrow row the 32px mark and 24px holder each have their own line.
    expect(boxes[0].height).toBe(width >= 1280 ? 57 : 107)

    if (width === 1280) {
      // Four containers in two lines: the first by name, the rest counted,
      // and the count is the way to all of them, on the volume's Overview.
      const four = row(page, "shared_media")
      await expect(four.getByRole("link", { name: "shop-web-1" })).toBeVisible()
      await expect(four.getByRole("link", { name: "+3 more containers" })).toHaveAttribute(
        "href",
        "/docker/volumes/shared_media",
      )
    }
  })
}

test("a size is a figure in its column, with no bar under it", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  await expect(row(page, "minio-data").getByText("14.2 GB")).toBeVisible()
  await expect(page.locator("[data-slot=volume-list] [class*=meter-track]")).toHaveCount(0)
})

test("removing a volume nothing mounts deletes it and its row leaves", async ({ page }) => {
  const mocks = await mockVolumes(page)
  await open(page)

  await row(page, "scratch").getByRole("button", { name: "Remove", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Delete volume" })
    .getByRole("button", { name: "Delete" })
    .click()
  await expect.poll(() => mocks.calls).toContain("DELETE /docker/volumes/scratch")
  await expect(row(page, "scratch")).toHaveCount(0)
})

test("a replacement between the check and DELETE needs a new review", async ({ page }) => {
  const archive = volumeLike("archive", { created: 8, size: 1024 })
  const replaced = volumeLike("archive", { created: 1, size: 1024 })
  await mockVolumes(page, { volumes: [archive] })
  const attempts: string[] = []
  await page.route("**/api/v1/docker/volumes/archive", (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    attempts.push(route.request().postDataJSON().expected.createdAt)
    if (attempts.length > 1) return route.fallback()
    Object.assign(archive, replaced)
    return route.fulfill({
      status: 409,
      json: { error: { code: "volume_changed", message: "The volume changed." } },
    })
  })
  await open(page)
  await row(page, "archive").getByRole("button", { name: "Remove", exact: true }).click()
  const question = page.getByRole("dialog", { name: "Delete volume" })
  const remove = question.getByRole("button", { name: "Delete" })
  const before = archive.createdAt
  await remove.click()
  await expect(question).toContainText("A different volume now has this name.")
  await expect(remove).toBeDisabled()
  expect(attempts).toEqual([before])
  await question.getByRole("button", { name: "I have read it" }).click()
  await remove.click()
  await expect(question).toBeHidden()
  expect(attempts).toEqual([before, replaced.createdAt])
})

test("Delete follows a volume that is mounted and then disappears while the question is open", async ({
  page,
}) => {
  const scratch = volumeLike("scratch", { created: 8, size: 1024 })
  const { calls } = await mockVolumes(page, { volumes: [scratch] })
  await open(page)
  await row(page, "scratch").getByRole("button", { name: "Remove", exact: true }).click()
  const question = page.getByRole("dialog", { name: "Delete volume" })
  const remove = question.getByRole("button", { name: "Delete" })
  await expect(question).toContainText("Nothing mounts it")
  scratch.usedBy = [mountLike("minio", "/data")]
  await nextRound(page)
  await expect(question).toContainText("scratch is mounted by minio")
  await expect(question).not.toContainText("Nothing mounts it")
  await expect(remove).toBeDisabled()
  scratch.name = "another-volume"
  await nextRound(page)
  await expect(question).toContainText("scratch is no longer listed")
  await expect(remove).toBeDisabled()
  expect(calls.filter((call) => call.startsWith("DELETE"))).toEqual([])
})

test("bulk Delete counts and sends only the chosen volumes still free", async ({ page }) => {
  const volumes = ["scratch", "cache", "archive"].map((name) =>
    volumeLike(name, { created: 8, size: 1024 }),
  )
  const { calls } = await mockVolumes(page, { volumes })
  await open(page)
  await page
    .getByRole("checkbox", { name: "Choose every volume shown that nothing mounts" })
    .click()
  await bar(page).getByRole("button", { name: "Delete 3 volumes" }).click()
  const question = page.getByRole("dialog")
  await expect(question.getByRole("listitem")).toHaveCount(3)
  volumes[0].usedBy = [mountLike("n8n", "/data")]
  volumes[1].name = "another-volume"
  await nextRound(page)
  await expect(question).toHaveAccessibleName("Delete 1 volume")
  await expect(question.getByRole("listitem")).toHaveCount(1)
  await expect(question.getByRole("listitem")).toContainText("archive")
  await question.getByRole("button", { name: "Delete 1" }).click()
  await expect(page.getByText("1 volume deleted")).toBeVisible()
  expect(calls.filter((call) => call.startsWith("DELETE"))).toEqual([
    "DELETE /docker/volumes/archive",
  ])
})

for (const bulk of [false, true])
  test(`${bulk ? "bulk" : "individual"} deletion waits for acknowledgement when a share is replaced with local data`, async ({
    page,
  }) => {
    const share = volumeLike("archive", { created: 48, size: 0, mountType: "cifs" })
    const { calls } = await mockVolumes(page, { volumes: [share] })
    await open(page)
    if (bulk) {
      await row(page, "archive").getByRole("checkbox").click()
      await bar(page).getByRole("button", { name: "Delete 1 volume" }).click()
    } else {
      await row(page, "archive").getByRole("button", { name: "Remove", exact: true }).click()
    }
    const question = page.getByRole("dialog")
    const remove = question.getByRole("button", { name: /^Delete/ })
    await expect(question).toContainText("keeps its files")
    if (bulk) {
      share.usedBy = [mountLike("minio", "/data")]
      await nextRound(page)
      await expect(question).toContainText("archive is mounted by minio")
      await expect(remove).toBeDisabled()
    }
    Object.assign(share, volumeLike("archive", { created: 1, size: 1024 }))
    // The single delete catches the replacement at the press, before the next poll.
    if (bulk) await nextRound(page)
    else await remove.click()
    await expect(question).toContainText("destroyed permanently")
    await expect(remove).toBeDisabled()
    expect(calls.filter((call) => call.startsWith("DELETE"))).toEqual([])
    await question.getByRole("button", { name: "I have read it" }).click()
    await remove.click()
    await expect(question).toBeHidden()
    expect(calls.filter((call) => call.startsWith("DELETE"))).toEqual([
      "DELETE /docker/volumes/archive",
    ])
  })

test("volumes nothing mounts are chosen and deleted together; a mounted one cannot be", async ({
  page,
}) => {
  const mocks = await mockVolumes(page)
  await open(page)

  // A mounted volume's box is drawn, disabled, with the reason.
  const held = row(page, "minio-data").getByRole("checkbox", { name: "Choose minio-data" })
  await expect(held).toBeDisabled()
  await expect(held).toHaveAccessibleDescription(/Mounted by 1 container/)

  // Choose every volume shown takes only those nothing mounts.
  await page
    .getByRole("checkbox", { name: "Choose every volume shown that nothing mounts" })
    .click()
  await expect(bar(page)).toContainText("5 volumes chosen · 2.9 GB")
  await row(page, "nas-backups").getByRole("checkbox").click()
  await row(page, "scratch").getByRole("checkbox").click()
  await expect(bar(page)).toContainText("3 volumes chosen · 2.9 GB")

  await bar(page).getByRole("button", { name: "Delete 3 volumes" }).click()
  const dialog = page.getByRole("dialog", { name: "Delete 3 volumes" })
  await expect(dialog.getByRole("listitem")).toHaveCount(3)
  await expect(dialog).toContainText("what a stack left when it was taken down")
  await dialog.getByRole("button", { name: "Delete 3" }).click()
  await expect(page.getByText("3 volumes deleted")).toBeVisible()
  expect(mocks.calls.filter((call) => call.startsWith("DELETE"))).toHaveLength(3)
  await expect(rows(page)).toHaveCount(VOLUMES.length - 3)
  await expect(bar(page)).toHaveCount(0)
  await expect(row(page, "scratch")).toHaveCount(1)
})

/**
 * Docker's delete of a local volume that mounts a folder or a share unmounts
 * it and removes the empty mount point: what it mounted keeps its files. The
 * dialogs said everything in it was destroyed.
 */
test("deleting a volume that mounts a share says the share keeps its files", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  await row(page, "nas-backups").getByRole("button", { name: "Remove", exact: true }).click()
  const one = page.getByRole("dialog", { name: "Delete volume" })
  await expect(one).toContainText(
    "Docker forgets nas-backups; what it mounts (cifs) keeps its files.",
  )
  await expect(one).not.toContainText("destroyed")
  await one.getByRole("button", { name: "Cancel" }).click()

  await row(page, "nas-backups").getByRole("checkbox").click()
  await row(page, "scratch").getByRole("checkbox").click()
  await row(page, "nextcloud_db").getByRole("checkbox").click()
  await bar(page).getByRole("button", { name: "Delete 3 volumes" }).click()
  const bulk = page.getByRole("dialog", { name: "Delete 3 volumes" })
  await expect(bulk).toContainText("Everything stored in 2 of them — 1.9 GB — is destroyed")
  await expect(bulk.getByRole("listitem").filter({ hasText: "nas-backups" })).toContainText(
    "cifs · files kept",
  )
  await bulk.getByRole("button", { name: "Cancel" }).click()

  // Only shares chosen: nothing is said to be destroyed.
  await row(page, "scratch").getByRole("checkbox").click()
  await row(page, "nextcloud_db").getByRole("checkbox").click()
  await bar(page).getByRole("button", { name: "Delete 1 volume" }).click()
  await expect(page.getByRole("dialog", { name: "Delete 1 volume" })).toContainText(
    "Docker forgets them; what they mount keeps its files.",
  )
})

test("a volume a bulk delete could not take stays chosen, said by name", async ({ page }) => {
  await mockVolumes(page, { refuse: ["scratch"] })
  await open(page)

  await row(page, "scratch").getByRole("checkbox").click()
  await row(page, "nextcloud_html").getByRole("checkbox").click()
  await bar(page).getByRole("button", { name: "Delete 2 volumes" }).click()
  await page
    .getByRole("dialog", { name: "Delete 2 volumes" })
    .getByRole("button", { name: "Delete 2" })
    .click()
  await expect(page.getByText("Could not delete scratch (1 deleted)")).toBeVisible()
  await expect(bar(page)).toContainText("1 volume chosen")
  await expect(row(page, "scratch").getByRole("checkbox")).toBeChecked()
  // Escape lets go of what is chosen before any filter.
  await page.keyboard.press("Escape")
  await expect(bar(page)).toHaveCount(0)
})

test("a new volume rises into the list", async ({ page }) => {
  const mocks = await mockVolumes(page)
  await open(page)

  await page.getByRole("button", { name: "Create volume" }).first().click()
  const dialog = page.getByRole("dialog", { name: "Create volume" })
  const name = dialog.getByRole("textbox", { name: "Name" })
  const submit = dialog.getByRole("button", { name: "Create" })
  await expect(name).toBeFocused()
  await expect(name).toHaveAccessibleDescription(/Volumes outlive the containers/)
  await name.fill("-bad/name")
  await expect(name).toHaveAttribute("aria-invalid", "true")
  await expect(name).toHaveAccessibleDescription(/Start with a letter or digit/)
  await expect(submit).toBeDisabled()
  await name.fill("photos")
  await submit.click()
  await expect.poll(() => mocks.calls).toContain("POST /docker/volumes/")
  await expect(row(page, "photos")).toHaveClass(/animate-rise/)
})

test("Enter pressed twice makes one volume", async ({ page }) => {
  const mocks = await mockVolumes(page)
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/docker/volumes/", async (route) => {
    if (route.request().method() === "POST") await held
    return route.fallback()
  })
  await open(page)

  await page.getByRole("button", { name: "Create volume" }).first().click()
  await page.getByLabel("Name").fill("photos")
  await page.getByLabel("Name").press("Enter")
  await page.getByLabel("Name").press("Enter")
  release()
  await expect(row(page, "photos")).toBeVisible()
  expect(mocks.calls.filter((call) => call === "POST /docker/volumes/")).toHaveLength(1)
})

test("a reader sees the readings and none of the controls", async ({ page }) => {
  await mockVolumes(page, { capabilities: ["read"], noBackups: true })
  await open(page)

  await expect(rows(page)).toHaveCount(VOLUMES.length)
  await expect(page.getByRole("button", { name: "Create volume" })).toHaveCount(0)
  await expect(reclaim(page)).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Remove/ })).toHaveCount(0)
  await expect(page.locator("[data-slot=volume-list] [role=checkbox]")).toHaveCount(0)
  // No coverage answer, so no backup chip or fact rather than a wrong one.
  await expect(chips(page).getByRole("button", { name: /^No current backup/ })).toHaveCount(0)
  await expect(page.getByText(/backups current/)).toHaveCount(0)
})

test("on a phone each row keeps its name, standing, backup and size, none of it cut", async ({
  page,
}) => {
  await mockVolumes(page)
  await open(page, 390, 844)

  await expect(page.getByRole("columnheader")).toHaveCount(0)
  const left = row(page, "nextcloud_db")
  await expect(left.getByText("prune deletes")).toBeVisible()
  await expect(left.getByText("no backup")).toBeVisible()
  await expect(left.getByText("1.9 GB")).toBeVisible()
  await expect(row(page, "shop_uploads").getByText("backed up", { exact: true })).toBeVisible()
  await expect(row(page, "minio-data").getByText("backup paused")).toBeVisible()
  const cut = await page
    .locator("[data-slot=volume-facts]")
    .evaluateAll((lines) => lines.filter((line) => line.scrollWidth > line.clientWidth).length)
  expect(cut).toBe(0)
  // Reclaim is on the phone too, and the row's menu, and the row is the way to the volume.
  await expect(reclaim(page)).toBeVisible()
  await expect(left.getByRole("button", { name: "More actions for nextcloud_db" })).toBeVisible()
  await expect(left.getByRole("link", { name: "nextcloud_db", exact: true })).toHaveAttribute(
    "href",
    "/docker/volumes/nextcloud_db",
  )
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)
})

test("a volume another filesystem backs is kept by a prune, and its password is not shown", async ({
  page,
}) => {
  await mockVolumes(page)
  await open(page)

  const nas = row(page, "nas-backups")
  await expect(nas.getByText("cifs mount")).toBeVisible()
  await expect(nas.getByText("not measurable")).toBeVisible()
  await expect(nas.getByText("not mounted", { exact: true })).toBeVisible()

  // Its page's Overview says why a prune keeps it, and its Configuration shows
  // its options with the share's password masked.
  await nas.getByRole("link", { name: "nas-backups", exact: true }).click()
  await expect(page.getByText(/A prune leaves it alone/)).toBeVisible()
  await choosePageView(page, "Configuration")
  await expect(
    page.getByText("o=addr=10.0.0.5,username=backup,password=••••••••••••,vers=3.0"),
  ).toBeVisible()
  await expect(page.getByText(/hunter2/)).toHaveCount(0)
})

test("a volume Docker refuses to remove says why and stays", async ({ page }) => {
  await mockVolumes(page, { refuse: ["scratch"] })
  await open(page)

  await row(page, "scratch").getByRole("button", { name: "Remove", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Delete volume" })
    .getByRole("button", { name: "Delete" })
    .click()
  await expect(page.getByText("Delete volume failed")).toBeVisible()
  await expect(page.getByText(/volume is in use/)).toBeVisible()
  // The confirmation stays open on a refusal; once it is closed the row is still there.
  await page.keyboard.press("Escape")
  await expect(row(page, "scratch")).toHaveCount(1)
})

/**
 * Docker decides as the prune runs. A volume it deleted that the dialog did
 * not name — unmounted after the list was read — is said, not left to be found.
 */
test("a reclaim that deleted more than it named says which", async ({ page }) => {
  await mockVolumes(page, { pruned: ["nextcloud_db", "nextcloud_html", "scratch", "n8n_data"] })
  await open(page)

  await reclaim(page).click()
  await page
    .getByRole("dialog", { name: "Reclaim 2.9 GB" })
    .getByRole("button", { name: "Reclaim" })
    .click()
  await expect(page.getByText(/^Deleted 4 volumes/)).toBeVisible()
  await expect(page.getByText(/Not on the list.*n8n_data/)).toBeVisible()
  // And the one it named that Docker kept, mounted again by then.
  await expect(
    page.getByText(/Kept because a container mounted it by then: 3f9ad2c8/),
  ).toBeVisible()
})

test("the palette reclaims, and narrows to what a reclaim would take", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  await page.keyboard.press("Control+k")
  const palette = page.getByRole("dialog")
  await palette.getByRole("option", { name: /Show the volumes a prune would delete/ }).click()
  await expect(rows(page)).toHaveCount(4)
  await page.keyboard.press("Control+k")
  await page
    .getByRole("dialog")
    .getByRole("option", { name: /Reclaim 2\.9 GB/ })
    .click()
  await expect(page.getByRole("dialog", { name: "Reclaim 2.9 GB" })).toBeVisible()
})

/**
 * Backing a volume up takes its files from where they are at every moment. A
 * bind volume's are the folder it binds (its mountpoint is an empty folder
 * until a container starts), so the row's Back up… hands that folder to the
 * Backups form. A share's are on this server only while a container uses it,
 * so its row offers no Back up… and says it is not backed up here, why on
 * hover; memory has nothing to back up.
 */
test("a row's Back up… takes a bind volume's folder, and a share's says it is not backed up here", async ({
  page,
}) => {
  const bound = volumeLike("photos_library", {
    size: 2.2 * 1024 ** 3,
    created: 24 * 12,
    mountType: "bind",
    options: { type: "none", o: "bind", device: "/srv/photos" },
    usedBy: [mountLike("jellyfin", "/photos", true)],
  })
  const memory = volumeLike("render_cache", {
    size: -1,
    refCount: -1,
    created: 2,
    mountType: "tmpfs",
    options: { type: "tmpfs", device: "tmpfs", o: "size=256m" },
  })
  await mockVolumes(page, {
    volumes: [...VOLUMES, bound, memory],
    emptyBy: { photos_library: ["Volume photos_library"], "nas-backups": ["All volumes"] },
  })
  await open(page)

  const share = row(page, "nas-backups")
  await expect(share.getByText("not backed up here", { exact: true })).toHaveAttribute(
    "title",
    /network share.*The backup All volumes takes its mountpoint, an empty folder/,
  )
  await expect(row(page, "render_cache").getByText("nothing to back up")).toHaveAttribute(
    "title",
    /memory/,
  )
  await share.getByRole("button", { name: "More actions for nas-backups" }).click()
  await expect(page.getByRole("menuitem", { name: "Open in Files" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Back up…" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)

  // A job of its mountpoint, which Back up… made before, is named on hover:
  // it is why the volume is not backed up.
  await expect(
    row(page, "photos_library").getByText("not backed up", { exact: true }),
  ).toHaveAttribute("title", /^The backup Volume photos_library takes its mountpoint/)
  await row(page, "photos_library")
    .getByRole("button", { name: "More actions for photos_library" })
    .click()
  await page.getByRole("menuitem", { name: "Back up…" }).click()
  // A new backup is started with the folder.
  await expect(page).toHaveURL(/\/backups\/new\?/)
  expect(new URL(page.url()).searchParams.get("source")).toBe("/srv/photos")
})
