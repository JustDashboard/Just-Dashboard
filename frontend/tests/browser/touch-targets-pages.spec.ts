import { expectPressBox, expectPressBoxes } from "./press-box"
import { expect, test, type Locator, type Page, type Route } from "@playwright/test"
import { mockKeys } from "./api-keys-fixture"
import { mockAudit } from "./audit-fixture"
import { mockDatabases } from "./database-fixture"
import { mockContainers } from "./docker-containers-fixture"
import { mockImages } from "./docker-images-fixture"
import { mockVolumes } from "./docker-volumes-fixture"
import { mockLensLogs, PG } from "./logs-lens-fixture"
import { admin, json as networkJson, mockNetwork } from "./network-fixture"
import { expectPhoneScreen } from "./phone-screen"
import { mockOverview, mockProxy, mockShowcase } from "./proxy-fixtures"
import { risen } from "./risen"
import { mockServices } from "./services-fixture"
import { mockSystemUsers } from "./system-users-fixture"
import { mockWorkbench } from "./workbench-fixture"

/**
 * The small things a thumb presses, on the pages the probes measured them on
 * (0.9.0, WP-38): the database switcher and the heads of a database's blocks,
 * the Images list's toolbar and rows, the tool panel's earlier runs, Git's group
 * commands, Terminal's tab strip and the proxy's two bands.
 *
 * A target is the box a press lands in, not the box that is drawn: a control
 * that draws 16px and carries a `hit-area` is a 44px target under a finger.
 * So each one is measured as its own box grown by an absolutely placed
 * `::before` or `::after`, and its `<label>`, then cut to every ancestor that
 * clips what is outside it (an overflow other than visible), because a press
 * outside the clip lands on whatever is under it instead.
 *
 * A press box reaching past its line must not make a scroller scroll: a
 * strip of tabs that moves sideways a few pixels, or a title bar that scrolls
 * up and down under a thumb, is the cost of a press box with no room. Each
 * route also checks that no scroller is bigger with the press boxes than
 * without them.
 */

type Small = { what: string; width: number; height: number }

const PRESSABLE =
  'a[href], button, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="checkbox"], [role="switch"], [role="radio"], [role="combobox"], input:not([type="hidden"]), select, textarea, summary'

/** The targets in `scope` whose press box is under `min` on either side. */
function smallTargets(scope: Locator, min = 24): Promise<Small[]> {
  return scope.evaluateAll(
    (roots, { min, selector }) => {
      type Box = { left: number; top: number; right: number; bottom: number }
      const px = (value: string) => parseFloat(value) || 0
      const union = (a: Box, b: Box): Box => ({
        left: Math.min(a.left, b.left),
        top: Math.min(a.top, b.top),
        right: Math.max(a.right, b.right),
        bottom: Math.max(a.bottom, b.bottom),
      })
      const meet = (a: Box, b: Box): Box => ({
        left: Math.max(a.left, b.left),
        top: Math.max(a.top, b.top),
        right: Math.min(a.right, b.right),
        bottom: Math.min(a.bottom, b.bottom),
      })
      /** An element's padding box, where its absolutely placed children are measured from. */
      const paddingBox = (el: Element): Box => {
        const box = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        return {
          left: box.left + px(style.borderLeftWidth),
          top: box.top + px(style.borderTopWidth),
          right: box.right - px(style.borderRightWidth),
          bottom: box.bottom - px(style.borderBottomWidth),
        }
      }
      const placesChildren = (el: Element) => {
        const style = getComputedStyle(el)
        return style.position !== "static" || style.transform !== "none"
      }
      const pressBox = (el: HTMLElement): Box => {
        const own = el.getBoundingClientRect()
        let box: Box = { left: own.left, top: own.top, right: own.right, bottom: own.bottom }
        for (const pseudo of ["::before", "::after"]) {
          const style = getComputedStyle(el, pseudo)
          if (style.content === "none" || style.position !== "absolute") continue
          if ([style.left, style.top, style.right, style.bottom].includes("auto")) continue
          let holder: Element | null = el
          while (holder && holder !== document.body && !placesChildren(holder)) {
            holder = holder.parentElement
          }
          const frame = paddingBox(holder ?? document.body)
          // A scaled holder scales the insets with it, and a box centred with
          // a translate is moved by it.
          const scale = el.offsetWidth ? own.width / el.offsetWidth : 1
          // (`-translate-y-1/2` is the `translate` property, not `transform`).
          const moved = style.translate === "none" ? [] : style.translate.split(" ")
          const matrix =
            style.transform === "none" ? { e: 0, f: 0 } : new DOMMatrixReadOnly(style.transform)
          const length = (value: string | undefined, size: string) =>
            value?.endsWith("%") ? (parseFloat(value) / 100) * px(size) : px(value ?? "0")
          const shift = {
            e: matrix.e + length(moved[0], style.width),
            f: matrix.f + length(moved[1], style.height),
          }
          box = union(box, {
            left: frame.left + (px(style.left) + shift.e) * scale,
            top: frame.top + (px(style.top) + shift.f) * scale,
            right: frame.right - (px(style.right) - shift.e) * scale,
            bottom: frame.bottom - (px(style.bottom) - shift.f) * scale,
          })
        }
        const label = el.closest("label")
        if (label) {
          const at = label.getBoundingClientRect()
          box = union(box, { left: at.left, top: at.top, right: at.right, bottom: at.bottom })
        }
        // Cut to every ancestor that clips, up to the first scroller. A
        // scroller clips to everything it can scroll to, not only what is in
        // view.
        for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
          const style = getComputedStyle(up)
          const clipsX = style.overflowX !== "visible"
          const clipsY = style.overflowY !== "visible"
          if (!clipsX && !clipsY) continue
          const frame = paddingBox(up)
          const scrolls = (overflow: string) => overflow === "auto" || overflow === "scroll"
          const clip: Box = {
            left: scrolls(style.overflowX) ? frame.left - up.scrollLeft : frame.left,
            right: scrolls(style.overflowX)
              ? frame.left - up.scrollLeft + up.scrollWidth
              : frame.right,
            top: scrolls(style.overflowY) ? frame.top - up.scrollTop : frame.top,
            bottom: scrolls(style.overflowY)
              ? frame.top - up.scrollTop + up.scrollHeight
              : frame.bottom,
          }
          box = meet(box, {
            left: clipsX ? clip.left : -Infinity,
            right: clipsX ? clip.right : Infinity,
            top: clipsY ? clip.top : -Infinity,
            bottom: clipsY ? clip.bottom : Infinity,
          })
          // What is outside a scroller's ancestors is scrolled into them first.
          if (scrolls(style.overflowX) || scrolls(style.overflowY)) break
        }
        return box
      }
      const shown = (el: HTMLElement) => {
        const box = el.getBoundingClientRect()
        if (box.width === 0 || box.height === 0) return false
        if (el.closest("[aria-hidden=true], [inert]")) return false
        const style = getComputedStyle(el)
        return style.visibility === "visible" && style.pointerEvents !== "none"
      }
      const name = (el: HTMLElement) => {
        const said =
          el.getAttribute("aria-label") || el.textContent?.trim() || el.getAttribute("title") || ""
        const slot = el.getAttribute("data-slot")
        return `${el.tagName.toLowerCase()}${slot ? `[${slot}]` : ""} "${said.slice(0, 40)}"`
      }
      const found: { what: string; width: number; height: number }[] = []
      const seen = new Set<Element>()
      for (const root of roots) {
        const all = [root, ...root.querySelectorAll(selector)].filter((el) => el.matches(selector))
        for (const el of all as HTMLElement[]) {
          if (seen.has(el) || !shown(el)) continue
          seen.add(el)
          const box = pressBox(el)
          const width = Math.round(box.right - box.left)
          const height = Math.round(box.bottom - box.top)
          if (Math.min(width, height) < min) found.push({ what: name(el), width, height })
        }
      }
      return found
    },
    { min, selector: PRESSABLE },
  )
}

/**
 * The scrollers on the page that are wider or taller with the press boxes in
 * `scope` than without them. Every `::after` in it placed past its control's
 * own box is pulled in to it, each scroller on the page is measured again, and
 * the two are compared.
 */
async function scrollersGrown(scope: Locator) {
  return scope.evaluateAll((roots) => {
    const reaching: Element[] = []
    for (const el of roots.flatMap((root) => [root, ...root.querySelectorAll("*")])) {
      const after = getComputedStyle(el, "::after")
      if (after.content === "none" || after.position !== "absolute") continue
      const insets = [after.left, after.top, after.right, after.bottom].map((v) => parseFloat(v))
      if (insets.some((v) => v < 0)) reaching.push(el)
    }
    const scrollers = [...document.querySelectorAll("body *")].filter((el) => {
      const style = getComputedStyle(el)
      return [style.overflowX, style.overflowY].some((v) => v === "auto" || v === "scroll")
    })
    const measure = () =>
      scrollers.map((el) => ({ width: el.scrollWidth, height: el.scrollHeight }))
    const withBoxes = measure()
    for (const el of reaching) el.setAttribute("data-press-box-off", "")
    const style = document.createElement("style")
    style.textContent = "[data-press-box-off]::after { inset: 0 !important; }"
    document.head.append(style)
    const without = measure()
    style.remove()
    for (const el of reaching) el.removeAttribute("data-press-box-off")
    const grown: string[] = []
    scrollers.forEach((el, index) => {
      const dw = withBoxes[index].width - without[index].width
      const dh = withBoxes[index].height - without[index].height
      if (dw > 0 || dh > 0) {
        const label =
          el.getAttribute("aria-label") ||
          el.getAttribute("data-slot") ||
          el.className.toString().slice(0, 60)
        grown.push(`${el.tagName.toLowerCase()} "${label}" +${dw}x+${dh}`)
      }
    })
    return grown
  })
}

/**
 * Every target in `scope` presses as 24px at least, and none makes a scroller
 * bigger. `handedOff` names targets that are short for a reason in a file
 * this pass does not own; each is a handoff in its outcome.
 */
async function expectTargets(scope: Locator, what: string, handedOff: RegExp[] = []) {
  await expect(scope.first()).toBeVisible()
  const small = (await smallTargets(scope)).filter(
    (target) => !handedOff.some((pattern) => pattern.test(target.what)),
  )
  expect(small, `${what}: press boxes under 24px`).toEqual([])
  expect(await scrollersGrown(scope), `${what}: scrollers grown by a press box`).toEqual([])
}

/** The menu and its radio choices are in a portal outside the strip. */
async function tapFilter(trigger: Locator, choice: RegExp) {
  await expectPressBox(trigger)
  await trigger.tap()
  const menu = trigger.page().getByRole("menu")
  const item = menu.getByRole("menuitemradio", { name: choice })
  await expect(item).toHaveAttribute("aria-checked", "false")
  await item.scrollIntoViewIfNeeded()
  await expectPressBox(item)
  await expect.poll(() => smallTargets(menu, 44)).toEqual([])
  await item.tap()
  await expect(menu).toBeHidden()
}

/** The startup choices fill more than a phone width, including the masked unit. */
async function startupStrip(page: Page) {
  await mockServices(page)
  await page.goto("/processes/services")
  const strip = page.getByRole("group", { name: "Startup", exact: true })
  await expect(strip.getByRole("button", { name: /^Masked/ })).toBeVisible()
  await risen(page)
  await strip.scrollIntoViewIfNeeded()
  expect(await strip.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
  return strip
}

const now = new Date().toISOString()

test.describe("wrapped toolbar targets", () => {
  test.use({ viewport: { width: 360, height: 780 }, hasTouch: true })

  for (const kind of ["image", "volume"]) {
    test(`Reclaim and the ${kind} filters keep their edges`, async ({ page }) => {
      if (kind === "image") await mockImages(page)
      else await mockVolumes(page)
      await page.goto(`/docker/${kind}s`)
      const toolbar = page.locator("[data-slot=list-toolbar]")
      const reclaim = toolbar.locator(`[data-slot=${kind}-reclaim]`)
      await expect(reclaim).toBeEnabled()
      const filter = toolbar.getByRole("button", { name: "Filters", exact: true })
      const clear = toolbar.getByRole("button", { name: "Clear every filter" })
      for (const width of [360, 320, 390]) {
        await page.setViewportSize({ width, height: 780 })
        await expectPressBox(reclaim)
        if (kind === "image")
          await expectPressBox(toolbar.getByRole("button", { name: "Check now" }))
        // A press can land even when the right side has escaped into the page gutter.
        const bar = (await toolbar.boundingBox())!
        const button = (await reclaim.boundingBox())!
        expect(button.x + button.width).toBeLessThanOrEqual(bar.x + bar.width + 1)

        await tapFilter(filter, kind === "image" ? /^Not in use/ : /^Reclaimable/)
        await expect(
          toolbar.getByText(kind === "image" ? "3 of 14 shown" : "4 of 16 shown"),
        ).toBeVisible()
        await expectPressBox(clear)
        await clear.tap()
        await expect(filter).toBeVisible()
        await expect(clear).toBeHidden()
      }
    })
  }

  test("service order and startup filters keep their edges", async ({ page }) => {
    await mockServices(page)
    await page.goto("/processes/services")
    await expectPressBox(page.getByRole("button", { name: "Order: Failed first" }))
    await expectPressBox(page.getByRole("button", { name: /^Any startup/ }))
  })

  test("account scope and system accounts keep their edges", async ({ page }) => {
    await mockSystemUsers(page)
    await page.goto("/system-users")
    const bar = page.locator("[data-slot=panel-toolbar]").filter({ hasText: "System accounts" })
    await expectPressBox(bar.getByRole("button", { name: /^Can sign in/ }))
    await expectPressBox(bar.getByRole("button", { name: "System accounts" }))
  })
})

test.describe("under a finger at 390", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("a database's switcher and the heads of its blocks", async ({ page }) => {
    await mockDatabases(page)
    await page.goto("/databases/1")
    await risen(page)
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true)

    // The switcher is the database's name in the header: 32px drawn under a
    // finger, where it was a 22px line of text.
    const switcher = page.getByRole("button", { name: /^Database: shop\. Switch database$/ })
    await expect(switcher).toBeVisible()
    expect((await switcher.boundingBox())!.height).toBeGreaterThanOrEqual(32)
    await expectTargets(switcher, "switcher")

    await expect(page.locator("main [data-slot=panel-header]").first()).toBeVisible()
    await expectTargets(page.locator("main [data-slot=panel-header]"), "block heads")
  })

  test("the workbench view picker keeps a full touch target in its strip", async ({ page }) => {
    await mockDatabases(page)
    await page.goto("/databases/4/query")
    const controls = page.locator("[data-page-views=workbench] [data-slot=page-view-controls]")
    await expect(controls.locator("[data-slot=page-view-picker]")).toBeVisible()
    await expect(controls).toHaveCSS("height", "44px")
    await expect(controls.locator("..")).toHaveCSS("height", "44px")
    await expectPressBox(controls.locator("[data-slot=page-view-picker]"))
    expect(await smallTargets(controls, 44)).toEqual([])
    expect(await scrollersGrown(controls)).toEqual([])
  })

  test("the Images list's toolbar and rows are boxes, not slivers", async ({ page }) => {
    await mockImages(page)
    await page.goto("/docker/images")
    await risen(page)
    // The toolbar includes the filters and Reclaim. Each image has its own menu.
    await expect(page.locator("[data-slot=image-reclaim]")).toBeEnabled()
    await expectTargets(page.getByRole("region", { name: "Every image" }), "image list")
  })

  test("a strip of chips scrolls sideways under a thumb, never up and down", async ({
    page,
    browserName,
  }) => {
    // Each press box reaches 8px past the chip's face. The strip used to
    // hold that much more than it showed, so a swipe along it moved it up.
    const strip = await startupStrip(page)
    expect(await strip.evaluate((el) => getComputedStyle(el).overflowX)).toBe("auto")
    // Mobile WebKit exposes neither mouse.wheel nor Chromium's touch event
    // protocol. Check the same horizontal and vertical bounds in its layout.
    if (browserName !== "chromium") {
      await strip.evaluate((el) => el.scrollTo({ top: 60, left: 100, behavior: "instant" }))
      await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
      expect(await strip.evaluate((el) => el.scrollTop)).toBe(0)
      return
    }
    const box = (await strip.boundingBox())!
    await page.mouse.move(box.x + 40, box.y + box.height / 2)
    await page.mouse.wheel(0, 60)
    // Fixed wait for a non-event: the wheel does not scroll the strip.
    await page.waitForTimeout(300)
    expect(await strip.evaluate((el) => el.scrollTop)).toBe(0)

    // The strip presses nothing itself on a phone (its padding is drawn over
    // its neighbours), so a swipe lands on what is under the thumb: it must
    // move the strip from a chip, from the gap between two (where it fell
    // through to the page), and from the bleed before the first.
    const cdp = await page.context().newCDPSession(page)
    const chips = await strip.evaluate((el) =>
      [...el.children].map((chip) => {
        const box = chip.getBoundingClientRect()
        return { left: box.left, right: box.right, middle: box.top + box.height / 2 }
      }),
    )
    const [first, second] = chips
    for (const [where, x] of [
      ["a chip", (second.left + second.right) / 2],
      ["the gap between two chips", (first.right + second.left) / 2],
      ["the bleed before the first chip", (box.x + first.left) / 2],
    ] as const) {
      await strip.evaluate((el) => (el.scrollLeft = 0))
      const at = { x: Math.round(x), y: Math.round(first.middle) }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] })
      for (let step = 1; step <= 12; step++) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: at.x - step * 10, y: at.y }],
        })
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      await expect
        .poll(() => strip.evaluate((el) => el.scrollLeft), { message: `a swipe from ${where}` })
        .toBeGreaterThan(0)
      expect(await strip.evaluate((el) => el.scrollTop)).toBe(0)
    }
  })

  // A swipe lands on what is under the thumb, and the strip presses nothing
  // itself here: a point on its line that no press box covered fell through
  // to the page. Ports spaces its groups 12px apart (`--strip-gap`), where 4px
  // of each gap fell through; Backups and Audit put a rule between two runs,
  // Backups' standing off with a margin that nothing covered; and Ports opens
  // and Audit closes on a group, whose outer chip reaches into the bleed.
  for (const [path, mock] of [
    ["/proxy/ports", (page: Page) => mockProxy(page, { included: true })],
    ["/backups", mockWorkbench],
    ["/audit", mockAudit],
  ] as const) {
    test(`every point along the line of a strip on ${path} lands in it`, async ({ page }) => {
      await mock(page)
      await page.goto(path)
      await risen(page)
      const strip = page.locator("main [data-chip-strip]:visible").first()
      await expect(strip.getByRole("button").first()).toBeVisible()
      const misses = await strip.evaluate((el) => {
        const chips = [...el.querySelectorAll(".hit-area")].map((c) => c.getBoundingClientRect())
        const top = Math.min(...chips.map((c) => c.top))
        const bottom = Math.max(...chips.map((c) => c.bottom))
        // From the strip's edge to the last chip's press box, or the screen's.
        const right = Math.min(innerWidth - 1, Math.max(...chips.map((c) => c.right)) + 4)
        const out: string[] = []
        for (const y of [top - 7.5, (top + bottom) / 2, bottom + 7.5]) {
          for (let x = Math.max(0, el.getBoundingClientRect().left) + 0.5; x < right; x += 0.5) {
            const hit = document.elementFromPoint(x, y)
            if (!hit || !el.contains(hit))
              out.push(`${x},${y - top}: ${hit?.outerHTML.slice(0, 60)}`)
          }
        }
        return out
      })
      expect(misses).toEqual([])
    })
  }

  test("the phone puts the site's filter and sort choices in one touch menu", async ({ page }) => {
    await mockShowcase(page)
    await page.goto("/proxy/sites")
    const button = page.getByRole("button", { name: "Filters", exact: true })
    await expectPressBox(button)
    await button.tap()
    const menu = page.getByRole("menu", { name: "Site filters", exact: true })
    await expectPhoneScreen(menu, "destinations", 390, 844)
    await expect(menu.getByText("Sort and filter sites", { exact: true })).toBeVisible()
    await expect(menu.getByText("Sort sites", { exact: true })).toBeVisible()
    await expect(menu.getByText("Filter sites", { exact: true })).toBeVisible()
    await expect.poll(() => smallTargets(menu, 44)).toEqual([])
    const name = menu.getByRole("menuitemradio", { name: "Name", exact: true })
    await expectPressBox(name)
    await name.tap()
    await expect(menu).toBeHidden()
    await expect(page.getByText("By name", { exact: true })).toBeVisible()
  })

  // A chip's press box reached 8px under its face, which the strip clipped
  // but still held as content: 36px of scroller showing 28, and the chip
  // pressed as its face. The strip makes the room itself now, so each one is
  // its line's height in the layout, holds nothing more, and every chip in it
  // presses as 44px under a finger.
  // Certificates scroll. Docker fits both filters and Sort on the first
  // line and can wrap Clear onto a second line after a choice.
  for (const [path, mock, choices] of [
    ["/proxy/certificates", mockShowcase, []],
    [
      "/docker/containers",
      mockContainers,
      [
        ["Filters", /^Stopped/, 2],
        ["Project: every project", /^shop-stack/, 2],
      ],
    ],
    [
      "/docker/images",
      mockImages,
      [
        ["Filters", /^Not in use/, 3],
        ["Registry: every answer", /^Update available/, 2],
      ],
    ],
    [
      "/docker/volumes",
      mockVolumes,
      [
        ["Filters", /^Reclaimable/, 4],
        ["Holder: every holder", /^shop/, 3],
      ],
    ],
  ] as const) {
    test(`a strip of chips on ${path} is one 28px line and holds only that`, async ({ page }) => {
      await mock(page)
      await page.goto(path)
      const strips = page.locator("[data-chip-strip]:visible")
      const rows = page.locator("main [data-slot$='-list'] [data-workspace-item]")
      if (choices.length) {
        await expect(rows.first()).toBeVisible()
        await expect(strips.getByRole("button")).toHaveCount(3)
        await expect(strips.getByRole("button", { name: /^Sort by / })).toBeVisible()
      }
      await risen(page)
      await expect(strips.first()).toBeVisible()
      const read = await strips.evaluateAll((all) =>
        all.map((el) => {
          const style = getComputedStyle(el)
          return {
            label: el.getAttribute("aria-label"),
            overflow: style.overflowX,
            sideways: el.scrollWidth - el.clientWidth,
            footprint:
              el.getBoundingClientRect().height +
              parseFloat(style.marginTop) +
              parseFloat(style.marginBottom),
            grown: el.scrollHeight - el.clientHeight,
          }
        }),
      )
      for (const strip of read) {
        expect(strip.overflow, path).toBe(choices.length ? "visible" : "auto")
        if (choices.length) expect(strip.sideways, path).toBe(0)
        expect(strip.footprint, `${strip.label}'s height in the layout`).toBeCloseTo(28, 1)
        expect(strip.grown, `${strip.label} holds more than it shows`).toBe(0)
      }
      await expectTargets(strips, `${path} chips`)
      expect(await smallTargets(strips, 44), `${path}: chips under 44px`).toEqual([])

      if (!choices.length) return
      const total = await rows.count()
      for (const [name, choice, count] of choices) {
        const trigger = strips.getByRole("button", { name, exact: true })
        await tapFilter(trigger, choice)
        await expect(rows).toHaveCount(count)
        await expect(strips.locator("[data-selected=true]")).toHaveCount(1)
        await expectPressBoxes(strips.getByRole("button"))
        const clear = strips.getByRole("button", { name: "Clear every filter" })
        await clear.tap()
        await expect(rows).toHaveCount(total)
        await expect(trigger).toBeVisible()
        await expect(clear).toBeHidden()
      }
    })
  }

  test("the tool panel's earlier runs are buttons of the shared height", async ({ page }) => {
    await mockNetwork(page, [], { session: admin })
    await page.route("**/api/v1/network/probe", (route) =>
      networkJson(route, {
        tool: "ping",
        target: "192.0.2.9",
        ok: true,
        output: "4 packets transmitted, 4 received",
        duration: "3s",
      }),
    )
    await page.route("**/api/v1/network/diagnostics/**", (route) => networkJson(route, []))
    await page.goto("/network/tools?tool=ping&target=192.0.2.9")
    await risen(page)
    const panel = page.locator("[data-slot=security-tools]")
    const run = panel.getByRole("button", { name: "Run", exact: true })
    await run.click()
    await expect(run).toBeEnabled()
    await run.click()
    const earlier = page.locator("[data-slot=tool-earlier]")
    await expect(earlier.getByRole("button")).not.toHaveCount(0)
    for (const chip of await earlier.getByRole("button").all()) {
      await expect(chip).toHaveAttribute("data-size", "xs")
    }
    await expectTargets(earlier, "earlier runs")
  })

  test("Git's group commands are buttons, not 20px words", async ({ page }) => {
    await mockGit(page)
    await page.goto("/git?repo=%2Fsrv%2Fapp")
    await risen(page)
    const changes = page.locator("[data-slot=changes-panel]")
    for (const name of ["Unstage all", "Discard all", "Stage all"]) {
      const command = changes.getByRole("button", { name, exact: true })
      // A Button (the tooltip's trigger takes over its data-slot).
      await expect(command).toHaveAttribute("data-size", "xs")
      // The one that destroys is red words on grey, as every such command is.
      await expect(command).toHaveAttribute(
        "data-variant",
        name === "Discard all" ? "danger" : "ghost",
      )
    }
    await expectTargets(changes, "changes panel")
  })

  test("Terminal's tab strip: its arrows in their own slots, nothing scrolls from a press box", async ({
    page,
  }) => {
    await mockTerminal(page)
    await page.goto("/terminal")
    await risen(page)
    const strip = page.locator("[data-slot=window-strip]:visible")
    await expect(strip.locator("[data-window]").first()).toBeVisible()
    const left = strip.getByRole("button", { name: "Scroll tabs left" })
    const right = strip.getByRole("button", { name: "Scroll tabs right" })
    await expect(right).toBeVisible()
    // The scroller must have room for a tab after both arrows and New window
    // have taken their slots, even beside a rail on a tablet.
    for (const arrow of [left, right]) {
      const box = (await arrow.boundingBox())!
      expect(Math.round(box.width)).toBeGreaterThanOrEqual(44)
      expect(Math.round(box.height)).toBeGreaterThanOrEqual(44)
    }
    const tabs = strip.locator("[aria-label='Terminal windows']")
    const rail = page.getByLabel("Terminal sessions")
    const handle = page.getByRole("separator", { name: "Sessions panel width" })
    for (const width of [390, 360, 800]) {
      await page.setViewportSize({ width, height: 844 })
      if (width === 800) await expect(handle).toBeVisible()
      const scroller = (await tabs.boundingBox())!
      const arrowBox = (await right.boundingBox())!
      expect(scroller.width).toBeGreaterThanOrEqual(128)
      expect(arrowBox.x).toBeGreaterThanOrEqual(scroller.x + scroller.width)
      expect(await tabs.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
      expect(await smallTargets(strip, 44)).toEqual([])
      await expectTargets(strip, "window strip")
      await expect(strip.getByRole("button", { name: "New window" })).toBeInViewport({ ratio: 1 })
      if (width === 360) {
        const bar = page.getByRole("navigation", { name: "Terminal" })
        await bar.getByRole("button", { name: "Sessions" }).tap()
        await expect(rail).toBeVisible()
        await expect(handle).toBeHidden()
        expect(await smallTargets(rail, 44)).toEqual([])
        await bar.getByRole("button", { name: "Terminal" }).tap()
      }
    }
    await right.tap()
    await expect(left).toBeEnabled()
    await left.tap()
    await expect(left).toBeDisabled()
  })

  // The overview's band went on 11 Dec 2026; a thumb presses its site cards,
  // its two short lists and the cards its logs are on a phone.
  test("the proxy overview's sites, certificates, changes and logs", async ({ page }) => {
    await mockOverview(page)
    await page.goto("/proxy")
    await risen(page)
    // A card's name is its link for the keyboard and a reader; a thumb presses
    // the card around it (`ChoiceRow` takes the press itself), so the card is
    // what is measured, and the 20px line inside it is not a second target.
    const cardNames = [/^a\[choice-press\] "Open /]
    for (const name of ["Sites", "Certificates", "Logs"]) {
      const region = page.getByRole("region", { name, exact: true })
      await expectTargets(region, name, cardNames)
      const cards = await region
        .locator("[data-slot=choice-row]")
        .evaluateAll((all) => all.map((card) => Math.round(card.getBoundingClientRect().height)))
      expect(Math.min(44, ...cards), `${name}: a card shorter than a thumb`).toBe(44)
    }
  })
})

/* ------------------------------------------------------------- fixtures -- */

const session = {
  authenticated: true,
  needsTotp: false,
  needsEnrollment: false,
  require2fa: false,
  capabilities: [
    "read",
    "service.control",
    "file.write",
    "terminal",
    "destructive",
    "system.admin",
  ],
  user: {
    id: 1,
    username: "operator",
    role: "admin",
    totpEnabled: true,
    disabled: false,
    mustChangePassword: false,
    lastLoginAt: now,
    createdAt: now,
  },
}

function reply(route: Route, body: unknown) {
  return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
}

/** A checkout with a file staged, one edited after staging and one never committed. */
async function mockGit(page: Page) {
  const repo = {
    path: "/srv/app",
    name: "app",
    branch: "main",
    upstream: "origin/main",
    remote: "https://github.com/acme/app.git",
    head: "abc1234",
    subject: "Ship the thing",
    author: "Ada",
    commitAt: now,
    dirty: true,
    changes: 3,
    staged: 2,
    untracked: 1,
    conflicts: 0,
    ahead: 1,
    behind: 2,
    detached: false,
  }
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    switch (path) {
      case "/auth/session":
        return reply(route, session)
      case "/git/":
        return reply(route, { available: true, repos: [repo] })
      case "/git/pull-requests":
        return reply(route, { available: true, repos: [] })
      case "/git/github/":
        return reply(route, { available: true, account: { loggedIn: false, gitConfigured: false } })
      case "/git/status":
        return reply(route, {
          repo,
          files: [
            {
              path: "a.txt",
              index: "M",
              worktree: "M",
              label: "modified",
              staged: true,
              unstaged: true,
            },
            {
              path: "b.txt",
              index: "A",
              worktree: "",
              label: "added",
              staged: true,
              unstaged: false,
            },
            {
              path: "new.txt",
              index: "?",
              worktree: "?",
              label: "untracked",
              staged: false,
              unstaged: true,
            },
          ],
          clean: false,
          stashes: 1,
          identity: { name: "Ada", email: "ada@example.com" },
        })
      case "/git/stashes":
        return reply(route, [
          { index: 0, sha: "s0", at: now, branch: "main", message: "parked work" },
        ])
      case "/git/diff":
        return reply(route, { diff: "diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n-one\n+two\n" })
      case "/files/list":
        return reply(route, { path: "/srv/app", entries: [] })
      case "/updates/self":
        return reply(route, { current: "0.9.0", latest: "0.9.0" })
    }
    return reply(route, [])
  })
}

/** One session with five windows: more tabs than a phone's title bar holds. */
async function mockTerminal(page: Page) {
  const windows = ["window-a", "window-b", "window-c", "window-d", "window-e"]
  await page.addInitScript(() => {
    localStorage.setItem("jd.terminal.renderer", "dom")
  })
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "")
    if (path === "/auth/session") return reply(route, session)
    if (path === "/terminal/") {
      return reply(route, {
        enabled: true,
        persistent: true,
        login: { user: "operator", home: "/home/operator", shell: "/bin/bash" },
        folders: [],
        sessions: [
          {
            id: "session-a",
            title: "session-a",
            live: true,
            windows: windows.length,
            createdAt: "2026-09-01T00:00:00Z",
            current: { id: windows[0], name: windows[0] },
          },
        ],
      })
    }
    if (/^\/terminal\/[^/]+\/windows$/.test(path)) {
      return reply(
        route,
        windows.map((id, index) => ({ id, name: id, index, cwd: "/home/operator/project" })),
      )
    }
    if (/^\/terminal\/[^/]+\/cwd$/.test(path)) {
      return reply(route, { cwd: "/home/operator/project" })
    }
    return reply(route, {})
  })
  await page.routeWebSocket("**/api/v1/**", (socket) => {
    socket.send(Buffer.from("operator@host:~/project$ "))
  })
}

// A mouse needs no room round a chip (its press box is the face), so on a
// narrow window the strip is a plain scroller: a wheel turned anywhere over it
// scrolls it, where with the finger's room it passed through the gaps.
test("on a narrow window under a mouse, a wheel over a strip's gap scrolls it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const strip = await startupStrip(page)
  expect(await page.evaluate(() => matchMedia("(pointer: fine)").matches)).toBe(true)
  const read = await strip.evaluate((el) => {
    const [first, second] = [...el.children].map((chip) => chip.getBoundingClientRect())
    const style = getComputedStyle(el)
    return {
      gap: { x: (first.right + second.left) / 2, y: first.top + first.height / 2 },
      pointerEvents: style.pointerEvents,
      height: el.getBoundingClientRect().height,
    }
  })
  expect(read.pointerEvents).toBe("auto")
  expect(read.height).toBe(28)
  await page.mouse.move(read.gap.x, read.gap.y)
  await page.mouse.wheel(80, 0)
  await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
})

// A strip that is one scrolling line from `sm` up (`oneLine`: the log lens's)
// makes the same room under a finger on a tablet, where it clipped its chips'
// press boxes to their faces.
test.describe("under a finger at 820", () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true })

  test("a one-line strip's chips press as 44px, all of it inside the bar", async ({ page }) => {
    await mockLensLogs(page)
    await page.goto(`/logs?source=${encodeURIComponent(PG)}`)
    await risen(page)
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true)
    const strip = page.locator("main [data-chip-strip]:visible").first()
    await expect(strip.getByRole("button").first()).toBeVisible()
    const read = await strip.evaluate((el) => {
      const style = getComputedStyle(el)
      return {
        scrolls: style.overflowX === "auto",
        footprint: el.getBoundingClientRect().height + parseFloat(style.marginTop),
        grown: el.scrollHeight - el.clientHeight,
        bar: el.parentElement!.getBoundingClientRect().height,
      }
    })
    expect(read.scrolls).toBe(true)
    expect(read.footprint).toBeCloseTo(28, 1)
    expect(read.grown).toBe(0)
    // At 40px the last of each press box lay over the row below the bar.
    expect(read.bar).toBeCloseTo(44, 0)
    await expectTargets(strip, "lens chips")
    expect(await smallTargets(strip, 44), "lens chips under 44px").toEqual([])
  })

  // The extra reach above and below the strip leaves its first face in
  // place. Inside the strip each line needs all 44px under a finger.
  test("a wrapped strip keeps its lines' footprint, and its chips press as 44px", async ({
    page,
  }) => {
    await mockAudit(page)
    await page.goto("/audit")
    await risen(page)
    const strip = page.locator("main [data-chip-strip]:visible").first()
    await expect(strip.getByRole("button").first()).toBeVisible()
    const read = await strip.evaluate((el) => {
      const style = getComputedStyle(el)
      const box = el.getBoundingClientRect()
      const chips = [...el.querySelectorAll(".hit-area")].map((c) => c.getBoundingClientRect())
      const top = Math.min(...chips.map((c) => c.top))
      const bottom = Math.max(...chips.map((c) => c.bottom))
      return {
        wraps: style.flexWrap === "wrap" && style.overflowX === "visible",
        lines: bottom - top,
        footprint: box.height + parseFloat(style.marginTop),
        // Where its first line would stand with no room: the room moves nothing.
        offset: top - box.top + parseFloat(style.top) + parseFloat(style.marginTop),
        // Every point of every face, its foot too, presses it (clear of the
        // rounded corners, which are not the face).
        stolen: [...el.querySelectorAll(".hit-area")].flatMap((chip) => {
          const face = chip.getBoundingClientRect()
          const out: string[] = []
          for (let y = face.top + 0.5; y < face.bottom; y += 1) {
            for (let x = face.left + 6.5; x < face.right - 6; x += 2) {
              const hit = document.elementFromPoint(x, y)
              if (!hit || !chip.contains(hit)) out.push(`${chip.textContent} ${x},${y}`)
            }
          }
          return out
        }),
      }
    })
    expect(read.wraps).toBe(true)
    expect(read.lines).toBeGreaterThan(28)
    expect(read.footprint).toBeCloseTo(read.lines, 1)
    expect(read.offset).toBeCloseTo(0, 1)
    expect(read.stolen).toEqual([])
    expect(await smallTargets(strip, 44), "audit chips under 44px").toEqual([])
  })
})

test.describe("landscape chip targets", () => {
  test.use({ hasTouch: true, viewport: { width: 844, height: 390 } })

  // A computed 44px target can still lose its outer pixels to another chip.
  async function checkEdges(strip: Locator) {
    await expect(strip).toBeVisible()
    await risen(strip.page())
    await strip.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
    await expectPressBoxes(strip.getByRole("button"))
  }

  test("touching either side of a wrapped row picks the right source on /backups/new", async ({
    page,
  }) => {
    await mockWorkbench(page)
    await page.goto("/backups/new")
    const strip = page.locator("main [data-chip-strip]").filter({
      has: page.getByRole("button", { name: /^All/ }),
    })
    await checkEdges(strip)
    const all = strip.getByRole("button", { name: /^All/ })
    const type = strip.getByRole("button", { name: /^Source type/ })
    const pressEdge = async (chip: Locator, offset: number) => {
      const box = (await chip.boundingBox())!
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 + offset)
    }
    await pressEdge(type, -21)
    await page.getByRole("menuitemradio", { name: /^Compose stacks/ }).tap()
    await expect(type).toHaveAccessibleName("Source type: Compose stacks")
    const sources = page
      .getByRole("group", { name: "On this server" })
      .getByRole("button", { name: /^Back up / })
    await expect(sources).toHaveCount(2)
    await sources.first().tap()
    // A taller viewport replaces the compact menu with individual type chips.
    // The selection must survive both presentations.
    await page.setViewportSize({ width: 320, height: 740 })
    const stacks = strip.getByRole("button", { name: /^Compose stacks/ })
    await expect(stacks).toHaveAttribute("aria-pressed", "true")
    await expect(strip.getByRole("button", { name: /^Picked/ })).toBeVisible()
    // Narrow enough that Compose stacks starts the second row.
    await page.setViewportSize({ width: 700, height: 600 })
    await checkEdges(strip)
    expect((await stacks.boundingBox())!.y).toBeGreaterThan((await all.boundingBox())!.y)
    await pressEdge(all, 21)
    await expect(all).toHaveAttribute("aria-pressed", "true")
    await expect(sources).toHaveCount(13)
    await pressEdge(stacks, -21)
    await expect(stacks).toHaveAttribute("aria-pressed", "true")
    await expect(sources).toHaveCount(2)
  })

  test("the backup editor keeps the full touch targets in a single row of filters", async ({
    page,
  }) => {
    await mockWorkbench(page)
    await page.goto("/backups/1/edit")
    const strip = page.locator("main [data-chip-strip]").filter({ hasText: "Picked" })
    await checkEdges(strip)
    const all = strip.getByRole("button", { name: /^All/ })
    const type = strip.getByRole("button", { name: /^Source type/ })
    const trigger = (await type.boundingBox())!
    expect(trigger.y).toBe((await all.boundingBox())!.y)
    // In landscape the open menu can cover the trigger. A tap must open it
    // without choosing the row that happens to land under the finger.
    await page.touchscreen.tap(trigger.x + trigger.width / 2, trigger.y + trigger.height / 2 - 21)
    const menu = page.getByRole("menu", { name: "Source type", exact: true })
    await expect(menu).toBeVisible()
    await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveCount(0)
    await page.getByRole("menuitemradio", { name: /^Compose stacks/ }).tap()
    await expect(type).toHaveAccessibleName("Source type: Compose stacks")
    await checkEdges(strip)
    const box = (await all.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 + 21)
    await expect(all).toHaveAttribute("aria-pressed", "true")
  })

  test("All keeps its right edge beside Administrators", async ({ page }) => {
    await mockKeys(page)
    await page.goto("/account/users")
    const strip = page.getByRole("group", { name: "Show", exact: true })
    await checkEdges(strip)
    const all = strip.getByRole("button", { name: "All", exact: true })
    const box = (await all.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2 + 21, box.y + box.height / 2)
    await expect(all).toHaveAttribute("aria-pressed", "true")
    await expect(strip.getByRole("button", { name: /^Administrators/ })).toHaveAttribute(
      "aria-pressed",
      "false",
    )
  })
})
