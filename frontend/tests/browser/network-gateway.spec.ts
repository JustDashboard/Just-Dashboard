import { expectTextFits } from "./text-fit"
import { doubleNetworkText, expectNetworkSubjects } from "./network-reflow"
import { expect, test, type Page } from "@playwright/test"
import { admin, json, loaded, mockNetwork, type Mutation } from "./network-fixture"
import { forwardPreview, gateway, overrides, pressure, protection } from "./network-gateway-fixture"
import { openPageViews } from "./page-views"
import { expectPressBox } from "./press-box"
import { expectPhoneScreen } from "./phone-screen"
import { stillFrame } from "./risen"

/**
 * The Gateway and Protection pages against a mocked API
 * (`network-gateway-fixture.ts`): what each renders from the shapes `netx`
 * writes, what its forms send, and the one refusal with a fix in the page —
 * "forwarding is off". The checks are about what the pages do with the
 * answers, which is the part a Go test cannot see.
 */

const clearPreview = { valid: true, impacts: [], flows: [] }

const open = async (page: Page, path: string, mutations: Mutation[] = [], data = overrides) => {
  await mockNetwork(page, mutations, { overrides: data })
  if (path === "/network/gateway")
    await answer(page, "/network/gateway/preview", clearPreview, mutations)
  await page.goto(path)
}

/** A blocklist's row. */
const blocklistRow = (page: Page, name: string) =>
  page.locator("#blocklists").getByRole("listitem").filter({ hasText: name })

/**
 * Review screenshots, for the eyes the checks do not have. Written only when
 * asked for, into the directory named — never into the tree.
 */
test.describe("screenshots", () => {
  const dir = process.env.JD_NETWORK_SHOTS
  test.skip(!dir, "set JD_NETWORK_SHOTS to a directory to capture them")

  for (const width of [390, 1440]) {
    test.describe(`${width} wide`, () => {
      test.use({ viewport: { width, height: 1000 } })
      for (const path of ["/network/gateway", "/network/protection"]) {
        test(`${path} at ${width}`, async ({ page }) => {
          await open(page, path)
          await loaded(page)
          await stillFrame(page)
          const name = path.replace(/^\/network\//, "")
          await page.screenshot({ path: `${dir}/${name}-${width}.png`, fullPage: true })
          for (let part = 1; part <= 8; part++) {
            const moved = await page.locator("[data-slot=page]").evaluate((element) => {
              let parent = element.parentElement
              while (parent && !/auto|scroll/.test(getComputedStyle(parent).overflowY)) {
                parent = parent.parentElement
              }
              if (!parent || parent.scrollTop + parent.clientHeight >= parent.scrollHeight - 1)
                return false
              parent.scrollTop += parent.clientHeight - 80
              return true
            })
            if (!moved) break
            await stillFrame(page)
            await page.screenshot({ path: `${dir}/${name}-${width}-scroll-${part}.png` })
          }
        })
      }

      test(`the forward editor and the blocklist dialog at ${width}`, async ({ page }) => {
        await open(page, "/network/gateway")
        await page.getByRole("button", { name: "Edit :8080 → 10.0.4.5:80" }).click()
        await stillFrame(page)
        await page.screenshot({ path: `${dir}/gateway-forward-${width}.png` })
        await page.keyboard.press("Escape")
        await page.goto("/network/protection")
        await page.getByRole("button", { name: "New blocklist" }).click()
        await stillFrame(page)
        await page.screenshot({ path: `${dir}/protection-blocklist-${width}.png` })
      })
    })
  }
})

test("the gateway reads its forwards and both lists, with no picture", async ({ page }) => {
  await open(page, "/network/gateway")
  // Where traffic goes was a wiring picture until 0.9.22 (#721); each forward's row says it.
  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
  // Each is a lit row that opens its editor, with a switch of its own.
  for (const title of [
    ":8080 → 10.0.4.5:80",
    ":25565 → 10.0.1.9:25565",
    ":27015 → 10.0.1.9:27015",
    ":8443 → 10.0.4.7:443",
  ]) {
    await expect(page.getByRole("button", { name: `Edit ${title}` })).toBeVisible()
    await expect(page.getByRole("switch", { name: `${title} in force` })).toBeVisible()
  }
  await expect(
    page.getByRole("switch", { name: ":8443 → 10.0.4.7:443 in force" }),
  ).not.toBeChecked()
  // The hand-offs live in Proxy & TLS.
  for (const [name, href] of [
    ["Open reverse proxy sites", "/proxy/sites"],
    ["Open TCP and UDP streams", "/proxy/streams"],
    ["Open certificates", "/proxy/certificates"],
  ]) {
    await expect(page.getByRole("link", { name })).toHaveAttribute("href", href)
  }
  const handoffs = page.locator("[data-slot=choice-card] a")
  await expect(handoffs).toHaveCount(3)
  await expect(page.locator("[data-slot=choice-card] a + svg")).toHaveCount(0)
})

test("a forward made by hand sends exactly what the form says", async ({ page }) => {
  const mutations: Mutation[] = []
  await open(page, "/network/gateway", mutations)
  await page.getByRole("button", { name: "Forward a port" }).first().click()
  const sheet = page.getByRole("dialog")
  await sheet.getByLabel("Name").fill("Grafana")
  await sheet.getByRole("radio", { name: "TCP", exact: true }).click()
  await sheet.getByLabel("Arrive on").click()
  await page.getByRole("option", { name: "ens3" }).click()
  await sheet.getByLabel("Public port").fill("3000")
  await sheet.getByLabel("Target address").fill("10.0.4.12")
  await sheet.getByLabel("Target port").fill("3001")
  await sheet.getByRole("button", { name: /Always/ }).click()
  await sheet.getByLabel("Allowed sources").fill("203.0.113.0/24, 198.51.100.7")
  const effect = sheet.locator("dl[aria-label=Translation]")
  await expect(effect).toContainText("TCP on ens3 :3000 → 10.0.4.12:3001")
  await expect(effect).toContainText("from 203.0.113.0/24, 198.51.100.7")
  await expect(effect).toContainText("always replace")
  await sheet.getByRole("button", { name: "Forward port" }).click()
  const saves = () => mutations.filter((m) => m.path !== "/network/gateway/preview")
  await expect.poll(() => saves().length).toBe(1)
  expect(saves()[0]).toEqual({
    method: "POST",
    path: "/network/gateway/forwards",
    body: {
      name: "Grafana",
      protocol: "tcp",
      interface: "ens3",
      ports: "3000",
      target: "10.0.4.12",
      targetPort: "3001",
      sourceNat: "always",
      sources: ["203.0.113.0/24", "198.51.100.7"],
    },
  })
})

for (const editor of [
  {
    kind: "forward",
    open: "Edit :25565 → 10.0.1.9:25565",
    save: "Save forward",
    field: "Target address",
    changed: "10.0.1.20",
    path: "/network/gateway/forwards/2",
  },
  {
    kind: "nat",
    open: "Edit 10.20.0.0/24 → ens3",
    save: "Save entry",
    field: "Network",
    changed: "10.30.0.0/24",
    path: "/network/gateway/nat/1",
  },
]) {
  test(`${editor.kind} saves only the current, successfully previewed draft`, async ({ page }) => {
    const mutations: Mutation[] = []
    await page.clock.install()
    await mockNetwork(page, mutations, {
      overrides,
      session: { ...admin, capabilities: ["read", "system.admin"] },
    })
    await page.goto("/network/gateway")
    const previews: Record<string, unknown>[] = []
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/network/gateway/preview", async (route) => {
      previews.push(route.request().postDataJSON())
      switch (previews.length) {
        case 2:
          await held
          return json(route, clearPreview)
        case 3:
          return json(
            route,
            { error: { code: "unavailable", message: "Preview unavailable" } },
            503,
          )
        case 4:
          return json(route, { ...clearPreview, valid: false, error: "Invalid address" })
        case 5:
          return json(route, {
            ...clearPreview,
            impacts: [{ severity: "refused", kind: "collision", message: "Already in use" }],
          })
        default:
          return json(route, {
            ...clearPreview,
            impacts: [{ severity: "warning", kind: "listener", message: "A listener would move" }],
          })
      }
    })
    await page.getByRole("button", { name: editor.open }).click()
    const sheet = page.getByRole("dialog")
    const save = sheet.getByRole("button", { name: editor.save })
    const field = sheet.getByLabel(editor.field, { exact: true })
    const original = await field.inputValue()
    const blocked = async () => {
      await expect(save).toBeDisabled()
      // Exercise the form handler independently of the disabled submit button.
      await sheet.locator("form").evaluate((form) => (form as HTMLFormElement).requestSubmit())
    }
    await expect(save).toBeEnabled()
    await expect(sheet.getByRole("button", { name: "Remove" })).toHaveCount(0)
    await page.clock.pauseAt(new Date(Date.now() + 2_000))
    await field.fill(editor.changed)
    await blocked()
    expect(previews).toHaveLength(1)
    await expect(sheet.getByText("A listener would move")).toHaveCount(0)
    await page.clock.resume()
    await expect.poll(() => previews.length).toBe(2)
    await blocked()
    // Restoring the original while the second preview is in flight must not revive the first.
    await field.fill(original)
    await blocked()
    release()
    await expect(sheet.getByText(/Preview unavailable/)).toBeVisible()
    await blocked()
    await sheet.getByRole("button", { name: "Try again" }).click()
    await expect(sheet.getByText(/Invalid address/)).toBeVisible()
    await blocked()
    await field.fill(editor.changed)
    await expect(sheet.getByText("Already in use")).toBeVisible()
    await blocked()
    await sheet.getByRole("button", { name: "Check again" }).click()
    await expect(sheet.getByText("A listener would move")).toBeVisible()
    if (editor.kind === "forward")
      await expect(sheet.getByRole("button", { name: "Decide again" })).toBeDisabled()
    expect(mutations).toEqual([])
    await save.click()
    await expect(sheet).toBeHidden()
    expect(mutations).toEqual([
      { method: "PUT", path: editor.path, body: previews[5][editor.kind] },
    ])
  })

  test(`a reader can inspect a ${editor.kind} without asking for an administrator's preview`, async ({
    page,
  }) => {
    await page.clock.install()
    const mutations: Mutation[] = []
    await mockNetwork(page, mutations, { overrides, session: { ...admin, capabilities: ["read"] } })
    await page.goto("/network/gateway")
    await page.getByRole("button", { name: editor.open }).click()
    const sheet = page.getByRole("dialog")
    await expect(sheet.getByLabel(editor.field, { exact: true })).toBeDisabled()
    for (const name of [editor.save, "Remove", "Decide again", "Check the target"])
      await expect(sheet.getByRole("button", { name })).toHaveCount(0)
    await expect(sheet.getByRole("link", { name: "Run one from External checks" })).toHaveCount(0)
    await page.clock.fastForward(1_000)
    expect(mutations).toEqual([])
  })
}

test("switching a forward off asks first and sends the whole forward with enabled false", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await open(page, "/network/gateway", mutations)
  await page.getByRole("switch", { name: ":8080 → 10.0.4.5:80 in force" }).click()
  await expect(page.getByRole("dialog")).toContainText("stops being passed on")
  expect(mutations).toEqual([])
  await page.getByRole("dialog").getByRole("button", { name: "Switch off" }).click()
  await expect.poll(() => mutations.length).toBe(1)
  expect(mutations[0]).toEqual({
    method: "PUT",
    path: "/network/gateway/forwards/1",
    body: {
      name: "Website",
      protocol: "tcp",
      interface: "",
      ports: "8080",
      target: "10.0.4.5",
      targetPort: "80",
      sourceNat: "auto",
      sources: [],
      enabled: false,
    },
  })
})

test("turning forwarding on after a refused save asks for a fresh review", async ({ page }) => {
  const mutations: Mutation[] = []
  await open(page, "/network/gateway", mutations)
  // Forwarding can switch off between a successful preview and the save.
  let refused = false
  await page.route("**/api/v1/network/gateway/forwards", async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    mutations.push({
      method: "POST",
      path: "/network/gateway/forwards",
      body: route.request().postDataJSON(),
    })
    if (refused) return json(route, { id: 9 })
    refused = true
    return json(
      route,
      {
        error: {
          code: "forwarding_off",
          message:
            "IPv4 forwarding is off, so nothing could pass through this server to the address. Turn it on on the Routing page first.",
        },
      },
      409,
    )
  })
  await page.getByRole("button", { name: "Forward a port" }).first().click()
  const sheet = page.getByRole("dialog")
  await sheet.getByLabel("Name").fill("Grafana")
  await sheet.getByLabel("Public port").fill("3000")
  await sheet.getByLabel("Target address").fill("10.0.4.12")
  const save = sheet.getByRole("button", { name: "Forward port" })
  await save.click()
  await expect(save).toBeDisabled()
  await answer(page, "/network/gateway/preview", forwardPreview, mutations)
  await sheet.getByRole("button", { name: "Turn on IPv4 forwarding" }).click()
  const changes = () => mutations.filter((m) => m.path !== "/network/gateway/preview")
  await expect(sheet.getByText(/caddy listens on/)).toBeVisible()
  expect(changes()).toHaveLength(2)
  await save.click()
  await expect.poll(() => changes().length).toBe(3)
  expect(changes().map((m) => `${m.method} ${m.path}`)).toEqual([
    "POST /network/gateway/forwards",
    "POST /network/forwarding/ipv4/on",
    "POST /network/gateway/forwards",
  ])
  expect(changes()[2].body).toEqual(changes()[0].body)
  await expect(sheet).toBeHidden()
})

test("a NAT preview offers the forwarding fix without saving an earlier draft", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await open(page, "/network/gateway", mutations)
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  let turningOn = false
  await page.route("**/api/v1/network/forwarding/ipv4/on", async (route) => {
    turningOn = true
    await held
    return json(route, {})
  })
  await answer(page, "/network/gateway/preview", {
    ...clearPreview,
    impacts: [{ severity: "refused", kind: "forwarding", message: "IPv4 forwarding is off." }],
  })
  await page.getByRole("button", { name: "Edit 10.20.0.0/24 → ens3" }).click()
  const sheet = page.getByRole("dialog")
  const save = sheet.getByRole("button", { name: "Save entry" })
  await sheet.getByRole("button", { name: "Turn on IPv4 forwarding" }).click()
  await expect.poll(() => turningOn).toBe(true)
  await expect(save).toBeDisabled()
  await answer(page, "/network/gateway/preview", clearPreview, mutations)
  await sheet.getByLabel("Network", { exact: true }).fill("10.31.0.0/24")
  release()
  await expect(save).toBeEnabled()
  expect(mutations.at(-1)?.body).toMatchObject({
    kind: "nat",
    id: 1,
    nat: { source: "10.31.0.0/24" },
  })
  expect(mutations.every((m) => m.path === "/network/gateway/preview")).toBe(true)
  await save.click()
  await expect(sheet).toBeHidden()
  expect(mutations.at(-1)).toMatchObject({
    method: "PUT",
    path: "/network/gateway/nat/1",
    body: { source: "10.31.0.0/24" },
  })
})

test("a firewall that will not let the gateway write says why and turns the commands off", async ({
  page,
}) => {
  await open(page, "/network/gateway", [], {
    ...overrides,
    "/network/gateway": {
      ...gateway,
      capability: {
        writable: false,
        reason: "firewalld filters forwarded traffic in its own nftables table.",
        firewall: "nftables",
        docker: false,
        blocker: {
          family: "inet",
          table: "filter",
          chain: "forward",
          rule: "ct mark 0x4a000000/0xff000000 accept",
        },
      },
    },
  })
  const notice = page.getByText("This firewall does not let the gateway write")
  await expect(notice).toBeVisible()
  await expect(page.getByText("ct mark 0x4a000000/0xff000000 accept")).toBeVisible()
  await expect(page.getByRole("button", { name: "Forward a port" })).toBeDisabled()
  await expect(page.getByRole("button", { name: "Share a network" })).toBeDisabled()
  await page.getByRole("button", { name: "Edit :8080 → 10.0.4.5:80" }).click()
  const sheet = page.getByRole("dialog")
  await expect(sheet.getByRole("button", { name: "Save forward" })).toBeDisabled()
  await expect(sheet.getByRole("button", { name: "Remove" })).toBeDisabled()
  await expect(sheet.getByText(/Checking what saving would do/)).toHaveCount(0)
})

test.describe("NAT on touch", () => {
  test.use({ hasTouch: true })

  for (const scale of [1, 2]) {
    test(`gateway evidence stays reachable and fills the phone at ${scale}x text`, async ({
      page,
    }) => {
      const mutations: Mutation[] = []
      await page.setViewportSize({ width: 320, height: 740 })
      await open(page, "/network/gateway", mutations)
      await loaded(page)
      if (scale === 2) await page.addStyleTag({ content: "html { font-size: 32px !important }" })
      const policy = page.getByRole("button", { name: "Policy evidence" })
      await expectPressBox(policy)
      await policy.tap()
      const screen = page.getByRole("dialog", { name: "Policy evidence" })
      await expectPhoneScreen(screen, "task", 320, 740)
      await expect(screen).toContainText("IPv4 entry admission · 1 missing")
      await expect(screen).toContainText("IPv4 forwarding")
      await expect(screen).toContainText("Each entry’s flow")
      const close = screen.getByRole("button", { name: "Close", exact: true })
      await expectPressBox(close)
      await close.tap()
      await expect(screen).toHaveCount(0)
      await expect(policy).toBeFocused()
      const game = page.getByRole("button", { name: /Admission missing: evidence for :27015/ })
      await game.tap()
      const entry = page.getByRole("dialog", { name: "Entry evidence" })
      await expectPhoneScreen(entry, "task", 320, 740)
      await expect(entry).toContainText("Arriving: A checked layer may drop it")
      await entry.getByRole("button", { name: "Close", exact: true }).tap()
      await expect(page.getByRole("dialog")).toHaveCount(0)
      expect(mutations).toEqual([])
    })
  }

  for (const width of [320, 360]) {
    test(`counter help clears the lower edge of Share a network at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 740 })
      await open(page, "/network/gateway")
      await loaded(page)
      const header = page.locator("[data-slot=panel-header]").filter({
        has: page.getByRole("heading", { name: "NAT", exact: true }),
      })
      await header.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
      const share = header.getByRole("button", { name: "Share a network" })
      const help = header.getByRole("button", { name: "About these counters" })
      await expectPressBox(share)
      await expectPressBox(help)
      // At 360px the touch boxes overlapped only near the button's left edge.
      const button = (await share.boundingBox())!
      const note = (await help.boundingBox())!
      const bottom = button.y + button.height / 2 + 22
      expect(note.y).toBeGreaterThanOrEqual(bottom)
      await page.touchscreen.tap(Math.ceil(button.x) + 10, bottom - 1)
      await expect(page.getByRole("dialog", { name: "Share a network out" })).toBeVisible()
    })
  }
})

test("a NAT entry the VPN page made is read-only here and leads there", async ({ page }) => {
  await open(page, "/network/gateway")
  const owned = page.getByRole("link", { name: "Open 10.8.0.0/24 → ens3 on the VPN page" })
  await expect(owned).toHaveAttribute("href", "/network/vpn")
  await expect(page.getByText("made by WireGuard wg0")).toBeVisible()
  // No switch to change it and no editor to remove it from.
  await expect(page.getByRole("switch", { name: /10\.8\.0\.0\/24/ })).toHaveCount(0)
  await expect(page.getByRole("switch", { name: /10\.20\.0\.0\/24/ })).toBeVisible()
  // The one made by hand opens an editor that can remove it.
  await page.getByRole("button", { name: "Edit 10.20.0.0/24 → ens3" }).click()
  await expect(page.getByRole("dialog").getByRole("button", { name: "Remove" })).toBeVisible()
})

test("a NAT entry made by hand sends exactly what the form says", async ({ page }) => {
  const mutations: Mutation[] = []
  await open(page, "/network/gateway", mutations)
  await page.getByRole("button", { name: "Share a network" }).click()
  const sheet = page.getByRole("dialog")
  await sheet.getByLabel("Name").fill("Office VLAN")
  await sheet.getByLabel("Network").fill("10.30.0.0/24")
  await sheet.getByLabel("Leaves through").click()
  await page.getByRole("option", { name: "ens3" }).click()
  await sheet.getByRole("button", { name: "Share network" }).click()
  const saves = () => mutations.filter((m) => m.path !== "/network/gateway/preview")
  await expect.poll(() => saves().length).toBe(1)
  expect(saves()[0]).toEqual({
    method: "POST",
    path: "/network/gateway/nat",
    body: {
      name: "Office VLAN",
      source: "10.30.0.0/24",
      interface: "ens3",
      toAddress: "",
      mode: "masquerade",
      translated: "",
      destinations: [],
    },
  })
})

test("a country choice survives scrolling the list and the rest of the phone form", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await page.setViewportSize({ width: 360, height: 640 })
  await open(page, "/network/protection", mutations)
  await page.getByRole("button", { name: "New blocklist" }).click()
  const dialog = page.getByRole("dialog")
  const country = dialog.getByRole("checkbox", { name: /Zimbabwe/ })
  const list = dialog
    .getByRole("list")
    .filter({ has: page.getByRole("checkbox", { name: /Zimbabwe/ }) })
  const form = dialog.locator("form")
  const firstTop = await form.evaluate((el) => el.getBoundingClientRect().top)
  await country.click()
  await expect(country).toBeChecked()
  expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  const name = dialog.getByRole("textbox", { name: "Name", exact: true })
  await name.fill("Southern Africa")
  const selection = dialog.getByLabel("Blocklist sources")
  await selection.scrollIntoViewIfNeeded()
  await expect(selection).toContainText("Zimbabwe")
  expect(await form.evaluate((el) => el.getBoundingClientRect().top)).toBeLessThan(firstTop)
  await dialog.getByRole("searchbox", { name: "Search countries" }).fill("Zimbabwe")
  await expect(country).toBeChecked()
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true })
  await expect(cancel).toBeInViewport({ ratio: 1 })
  await cancel.click()
  await expect(dialog).toHaveCount(0)
  expect(mutations).toHaveLength(0)
})

test("a country blocklist sends lower-case codes", async ({ page }) => {
  const mutations: Mutation[] = []
  await open(page, "/network/protection", mutations)
  await page.getByRole("button", { name: "New blocklist" }).click()
  const dialog = page.getByRole("dialog")
  const search = dialog.getByRole("searchbox", { name: "Search countries" })
  await search.fill("china")
  await dialog.getByRole("checkbox", { name: /China/ }).click()
  await search.fill("russia")
  await dialog.getByRole("checkbox", { name: /Russia/ }).click()
  await expect(dialog.getByLabel("Blocklist sources")).toContainText("China · Russia")
  await dialog.getByRole("button", { name: "Make list" }).click()
  await expect.poll(() => mutations.length).toBe(1)
  expect(mutations[0]).toEqual({
    method: "POST",
    path: "/network/protection/blocklists",
    body: {
      name: "China, Russia",
      kind: "country",
      entries: [],
      countries: ["cn", "ru"],
      url: "",
      preset: "",
      refresh: "24h",
    },
  })
})

test("a feed is picked by its preset and a manual list by its addresses", async ({ page }) => {
  const mutations: Mutation[] = []
  await open(page, "/network/protection", mutations)
  await page.getByRole("button", { name: "New blocklist" }).click()
  let dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: /A feed/ }).click()
  await dialog.getByRole("button", { name: /FireHOL level 1/ }).click()
  await expect(dialog.getByLabel("Blocklist sources")).toContainText("FireHOL level 1")
  await dialog.getByRole("button", { name: "Make list" }).click()
  await expect.poll(() => mutations.length).toBe(1)
  expect(mutations[0].body).toEqual({
    name: "FireHOL level 1",
    kind: "feed",
    entries: [],
    countries: [],
    url: "",
    preset: "firehol-level1",
    refresh: "24h",
  })
  await page.getByRole("button", { name: "New blocklist" }).click()
  dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: /Addresses I type/ }).click()
  await dialog.getByLabel("Addresses and networks").fill("198.51.100.9\n203.0.113.0/24")
  await dialog.getByLabel("Name").fill("Noise")
  await expect(dialog.getByLabel("Blocklist sources")).toContainText("198.51.100.9, 203.0.113.0/24")
  await dialog.getByRole("button", { name: "Make list" }).click()
  await expect.poll(() => mutations.length).toBe(2)
  expect(mutations[1].body).toEqual({
    name: "Noise",
    kind: "manual",
    entries: ["198.51.100.9", "203.0.113.0/24"],
    countries: [],
    url: "",
    preset: "",
  })
})

test("the protection page reads the lists, the limits and the trusted set", async ({ page }) => {
  await open(page, "/network/protection")
  await expect(page.getByRole("button", { name: "Edit China and Russia" })).toBeVisible()
  await expect(page.getByText("China · Russia")).toBeVisible()
  // The last fetch's failure is the row's state, and its words are in the editor.
  const firehol = blocklistRow(page, "FireHOL level 1")
  await expect(firehol.getByText("Fetch failed").filter({ visible: true })).toBeVisible()
  await page.getByRole("button", { name: "Edit FireHOL level 1" }).click()
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText(
    "the feed answered 503; the copy from two days ago is in force",
  )
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: "Edit SSH" })).toBeVisible()
  await expect(
    page.getByText("22/tcp · 10 new connections a minute per address, bursts of 5 · drop"),
  ).toBeVisible()
  await expect(page.getByRole("meter", { name: "Connection table fullness" })).toHaveAttribute(
    "aria-valuenow",
    "18",
  )
  await expect(page.getByText("your allowlist")).toBeVisible()
  await page.getByRole("button", { name: "198.51.100.23 actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Stop trusting" })).toBeVisible()
})

test("a list holding the reader's address and an untrusted reader are each said", async ({
  page,
}) => {
  await open(page, "/network/protection", [], {
    ...overrides,
    "/network/protection": {
      ...protection,
      clientTrusted: false,
      blocklists: protection.blocklists.map((l) => (l.id === 2 ? { ...l, containsYou: true } : l)),
    },
  })
  await expect(page.getByText("Spamhaus DROP holds your own address")).toBeVisible()
  await expect(page.getByText("Your own address is not trusted")).toBeVisible()
})

test("staged kernel settings post exactly the settings that changed", async ({ page }) => {
  const mutations: Mutation[] = []
  await open(page, "/network/protection?tab=kernel", mutations)
  // Stage IPv6 redirects from On to Off.
  await page.getByRole("switch", { name: "Accept ICMP redirects (IPv6)" }).click()
  await page.getByLabel("SYN backlog", { exact: true }).fill("4096")
  const bar = page.getByRole("region", { name: "Save changes" })
  await expect(bar).toContainText("2 unsaved changes")
  await bar.getByRole("button", { name: "Save" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("SYN backlog")
  expect(mutations).toEqual([])
  await dialog.getByRole("button", { name: "Apply" }).click()
  await expect.poll(() => mutations.length).toBe(1)
  expect(mutations[0]).toEqual({
    method: "POST",
    path: "/network/protection/settings",
    body: {
      values: {
        "net.ipv6.conf.all.accept_redirects": "0",
        "net.ipv4.tcp_max_syn_backlog": "4096",
      },
    },
  })
})

test("a number outside its range holds the apply back", async ({ page }) => {
  await open(page, "/network/protection?tab=kernel")
  await page.getByLabel("SYN-ACK retries", { exact: true }).fill("9")
  await expect(page.getByText("A whole number from 1 to 5.")).toBeVisible()
  await expect(
    page.getByRole("region", { name: "Save changes" }).getByRole("button", { name: "Save" }),
  ).toBeDisabled()
})

test("a rate limit sends what the form says", async ({ page }) => {
  const mutations: Mutation[] = []
  await open(page, "/network/protection", mutations)
  await page.getByRole("button", { name: "New limit" }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Name").fill("Postgres")
  await dialog.getByLabel("Ports").fill("5432")
  await dialog.getByLabel("New connections").fill("30")
  await dialog.getByLabel("Open at once, per address").fill("20")
  await dialog.getByRole("radio", { name: "Reject" }).click()
  await expect(dialog.getByLabel("Limit summary")).toContainText(
    "Postgres · 5432/tcp · 30 new connections a minute per address",
  )
  await expect(dialog.getByLabel("Limit summary")).toContainText("reject")
  await dialog.getByRole("button", { name: "Make limit" }).click()
  await expect.poll(() => mutations.length).toBe(1)
  expect(mutations[0]).toEqual({
    method: "POST",
    path: "/network/protection/limits",
    body: {
      name: "Postgres",
      protocol: "tcp",
      ports: "5432",
      rate: 30,
      per: "minute",
      burst: 0,
      perSource: true,
      maxConnections: 20,
      globalConnections: 0,
      profile: "",
      action: "reject",
    },
  })
})

/**
 * A card that is given a title but no `verb` draws nothing and names nothing
 * (`ChoiceCard` without a verb is only its children), so every control in every
 * dialog these pages open is asked for its accessible name: none may be empty.
 */
test.describe("every control in every dialog has a name", () => {
  const dialogs: [string, string, (page: Page) => Promise<void>][] = [
    [
      "a new forward",
      "/network/gateway",
      (page) => page.getByRole("button", { name: "Forward a port" }).first().click(),
    ],
    [
      "an existing forward",
      "/network/gateway",
      (page) => page.getByRole("button", { name: "Edit :8080 → 10.0.4.5:80" }).click(),
    ],
    [
      "a new NAT entry",
      "/network/gateway",
      (page) => page.getByRole("button", { name: "Share a network" }).click(),
    ],
    [
      "an existing NAT entry",
      "/network/gateway",
      (page) => page.getByRole("button", { name: "Edit 10.20.0.0/24 → ens3" }).click(),
    ],
    [
      "a new blocklist",
      "/network/protection",
      (page) => page.getByRole("button", { name: "New blocklist" }).click(),
    ],
    [
      "an existing country list",
      "/network/protection",
      (page) => page.getByRole("button", { name: "Edit China and Russia" }).click(),
    ],
    [
      "an existing manual list",
      "/network/protection",
      (page) => page.getByRole("button", { name: "Edit Scanners I found" }).click(),
    ],
    [
      "a new limit",
      "/network/protection",
      (page) => page.getByRole("button", { name: "New limit" }).click(),
    ],
    [
      "an existing limit",
      "/network/protection",
      (page) => page.getByRole("button", { name: "Edit SSH" }).click(),
    ],
  ]
  for (const [label, path, opener] of dialogs) {
    test(label, async ({ page }) => {
      await open(page, path)
      await opener(page)
      const dialog = page.getByRole("dialog")
      await expect(dialog).toBeVisible()
      // A dialog with controls that did render is the premise of the rest.
      expect(await dialog.getByRole("button").count()).toBeGreaterThan(1)
      for (const role of ["button", "checkbox", "combobox", "switch", "radio", "link"] as const) {
        await expect(dialog.getByRole(role, { name: /^$/ })).toHaveCount(0)
      }
    })
  }

  test("each kind of a new blocklist", async ({ page }) => {
    await open(page, "/network/protection")
    await page.getByRole("button", { name: "New blocklist" }).click()
    const dialog = page.getByRole("dialog")
    for (const kind of [/A feed/, /Addresses I type/, /Countries/]) {
      await dialog.getByRole("button", { name: kind }).click()
      for (const role of ["button", "checkbox", "combobox", "radio"] as const) {
        await expect(dialog.getByRole(role, { name: /^$/ })).toHaveCount(0)
      }
    }
  })
})

/** Answers one POST path with a body, recording the request like the fixture does. */
async function answer(page: Page, path: string, body: unknown, mutations: Mutation[] = []) {
  await page.route(`**/api/v1${path}`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    mutations.push({ method: "POST", path, body: route.request().postDataJSON() })
    return json(route, body)
  })
}

test.describe("installed, measured and previewed", () => {
  test("a forward's row says what is installed and what was measured", async ({ page }) => {
    await open(page, "/network/gateway")
    // Verified from outside is said on the row; a drifted decision is tagged.
    const website = page.getByRole("listitem").filter({ hasText: "Website" })
    await expect(website.getByText("Verified from outside")).toBeVisible()
    await expect(website).not.toContainText("reached from an external source")
    const minecraft = page.getByRole("listitem").filter({ hasText: "Minecraft" })
    await expect(minecraft.getByText("auto decision drifted")).toBeVisible()
    // The chains can be in place even when one translation is missing admission.
    const summary = page.getByRole("region", { name: "About the gateway" })
    await expect(
      summary.getByRole("button", { name: /^Chains Admission present Policy evidence$/ }),
    ).toBeVisible()
    await expect(summary.getByText("IPv4 entry admission · 1 missing")).toBeVisible()
    await expect(summary).not.toContainText("IPv6 entry admission")
    // A forward whose admission rule is missing says so in its title.
    const game = page.getByRole("listitem").filter({ hasText: "Game server" })
    await expect(game.getByText("Admission missing")).toBeVisible()
    // What the counters are is the note beside each section's total.
    await page.getByRole("button", { name: "About these counters" }).first().focus()
    await expect(page.getByRole("tooltip")).toContainText(
      "Live counters belong to table generation 41",
    )
    await page.keyboard.press("Escape")
    // The one-to-one mapping reads as one, in its row.
    await expect(page.getByText("Mail host · one-to-one with 203.0.113.25/32")).toBeVisible()
  })

  test("phone rows keep exposure and warnings visible and put traffic in details", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await open(page, "/network/gateway")
    const website = page.getByRole("listitem").filter({ hasText: "Website" })
    await expect(website).toContainText("TCP · anyone · any device")
    await expect(website).not.toContainText("packets")
    const game = page.getByRole("listitem").filter({ hasText: "Game server" })
    await expect(game).toContainText("UDP · 3 sources · on ens3")
    for (const label of ["Admission missing", "drifted", "Verified from outside"]) {
      const text = page.locator("[data-slot=choice-row]").getByText(label, { exact: true })
      await expect(text).toBeVisible()
      expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    await website.getByRole("button", { name: "Edit :8080 → 10.0.4.5:80" }).click()
    const detail = page.getByRole("region", { name: "Readiness and evidence" })
    await expect(detail).toContainText("Since load")
    await expect(detail).toContainText(/184[\d.]*k packets/)
    await expect(detail).toContainText(/packets since .+ across \d+ reload/)
  })

  test("the editor checks the target, shows external evidence and re-decides", async ({ page }) => {
    const mutations: Mutation[] = []
    await mockNetwork(page, mutations, { overrides })
    await answer(page, "/network/gateway/preview", clearPreview, mutations)
    await answer(
      page,
      "/network/gateway/verify",
      {
        status: "refused",
        detail: "The target refused the connection.",
        target: "10.0.1.9:25565",
        protocol: "tcp",
        checkedAt: new Date().toISOString(),
        basis: "A TCP connection from this server to the target.",
        current: true,
      },
      mutations,
    )
    await page.goto("/network/gateway")
    await page.getByRole("button", { name: "Edit :25565 → 10.0.1.9:25565" }).click()
    const sheet = page.getByRole("dialog")
    await expect(sheet.getByText("The host's networks changed since auto decided")).toBeVisible()
    await sheet.getByRole("button", { name: "Check the target" }).click()
    await expect(sheet.getByText("10.0.1.9:25565 refused the connection")).toBeVisible()
    // The editor's dry run is asked 400ms after it opens, so it can land after the check.
    const changes = () => mutations.filter((m) => m.path !== "/network/gateway/preview")
    expect(changes().at(-1)).toEqual({
      method: "POST",
      path: "/network/gateway/verify",
      body: { forwardId: 2 },
    })
    await expect(sheet.getByRole("link", { name: "Run one from External checks" })).toHaveAttribute(
      "href",
      "/network/external",
    )
    await sheet.getByRole("button", { name: "Decide again" }).click()
    await expect.poll(() => changes().at(-1)?.path).toBe("/network/gateway/forwards/2")
    expect(changes().at(-1)?.method).toBe("PUT")
    // The verified forward shows its external source instead.
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "Edit :8080 → 10.0.4.5:80" }).click()
    await expect(
      page.getByRole("dialog").getByText("Controlled source A connected to 203.0.113.20:8080"),
    ).toBeVisible()
  })

  test("a new forward's editor previews what saving would do", async ({ page }) => {
    const mutations: Mutation[] = []
    await mockNetwork(page, mutations, { overrides })
    await answer(page, "/network/gateway/preview", forwardPreview, mutations)
    await page.goto("/network/gateway")
    await page.getByRole("button", { name: "Forward a port" }).first().click()
    const sheet = page.getByRole("dialog")
    await sheet.getByLabel("Name").fill("Grafana")
    await sheet.getByLabel("Public port").fill("3000")
    await sheet.getByLabel("Target address").fill("10.0.4.12")
    const impacts = sheet.getByRole("region", { name: "What saving does" })
    await expect(impacts.getByText("caddy listens on 0.0.0.0:3000")).toBeVisible()
    await expect(impacts.getByText("Arriving: Passes every checked layer")).toBeVisible()
    const preview = mutations.find((m) => m.path === "/network/gateway/preview")
    expect(preview?.body).toEqual({
      kind: "forward",
      id: 0,
      forward: {
        name: "Grafana",
        protocol: "both",
        interface: "",
        ports: "3000",
        target: "10.0.4.12",
        targetPort: "",
        sourceNat: "auto",
        sources: [],
      },
    })
    // Editing retires the previous result even before the new preview can be submitted.
    await sheet.getByLabel("Target address").clear()
    await expect(impacts).toHaveCount(0)
    // Previewing changes nothing.
    expect(mutations.filter((m) => m.path !== "/network/gateway/preview")).toEqual([])
  })

  test("a one-to-one NAT entry sends its mode and public side", async ({ page }) => {
    const mutations: Mutation[] = []
    await open(page, "/network/gateway", mutations)
    await page.getByRole("button", { name: "Share a network" }).click()
    const sheet = page.getByRole("dialog")
    await sheet.getByLabel("Name").fill("Mail")
    await sheet.getByLabel("Network").fill("10.0.4.26")
    await sheet.getByLabel("Leaves through").click()
    await page.getByRole("option", { name: "ens3" }).click()
    await sheet.getByRole("button", { name: /One-to-one/ }).click()
    await sheet.getByLabel("Public address or network").fill("203.0.113.26")
    await expect(sheet.locator("dl[aria-label=Translation]")).toContainText(
      "IPv4 on ens3 · 10.0.4.26 ↔ 203.0.113.26 · both directions",
    )
    await sheet.getByRole("button", { name: "Share network" }).click()
    await expect
      .poll(() => mutations.filter((m) => m.path === "/network/gateway/nat").length)
      .toBe(1)
    expect(mutations.find((m) => m.path === "/network/gateway/nat")?.body).toEqual({
      name: "Mail",
      source: "10.0.4.26",
      interface: "ens3",
      toAddress: "",
      mode: "one-to-one",
      translated: "203.0.113.26",
      destinations: [],
    })
  })

  test("policy evidence shows each entry's modeled flow and what was not read", async ({
    page,
  }) => {
    await open(page, "/network/gateway")
    // The evidence is behind the admission word in the identity line.
    await page.getByRole("button", { name: "Policy evidence" }).click()
    const evidence = page.getByRole("dialog")
    await expect(evidence.getByText("Each entry\u2019s flow, as modeled")).toBeVisible()
    await expect(
      evidence.getByText("Game server · arriving: A checked layer may drop it"),
    ).toBeVisible()
    await page.keyboard.press("Escape")
    // And an entry's own part of it is behind the state word on its row,
    // without opening the row's editor.
    await page
      .getByRole("button", { name: "Admission missing: evidence for :27015 → 10.0.1.9:27015" })
      .click()
    await expect(page.getByRole("dialog")).toContainText("Arriving: A checked layer may drop it")
    await expect(page.getByRole("dialog")).toHaveCount(1)
    await expect(page.getByRole("textbox", { name: "Name" })).toHaveCount(0)
  })
})

test.describe("protection lifecycle", () => {
  test("lists say their schedule, last change, integrity and staleness", async ({ page }) => {
    // Read the schedule forty minutes before the retry, as the fixture was
    // drawn. A worker can keep this module loaded past that retry.
    const sample = protection.blocklists.find((list) => list.name === "FireHOL level 1")
    if (!sample || !("nextRefresh" in sample)) throw new Error("Missing blocklist retry time")
    await page.clock.setFixedTime(new Date(Date.parse(sample.nextRefresh) - 40 * 60_000))
    await open(page, "/network/protection")
    // A row is one line: its coverage is on it, its schedule and state in columns.
    await expect(page.getByText(/China · Russia · 412M IPv4 addresses \(9\.59%\)/)).toBeVisible()
    const drop = blocklistRow(page, "Spamhaus DROP")
    await expect(drop.getByText("Signed", { exact: true }).filter({ visible: true })).toBeVisible()
    await expect(drop.getByText(/every 6 hours · fetched/)).toBeVisible()
    await expect(drop.getByText(/next in \d/)).toBeVisible()
    const firehol = blocklistRow(page, "FireHOL level 1")
    await expect(firehol.getByText(/3 failed · next in/)).toBeVisible()
    // What the row has no room for is the head of the list's editor.
    await page.getByRole("button", { name: "Edit China and Russia" }).click()
    const about = page.getByRole("region", { name: "About China and Russia" })
    await expect(about).toContainText("412M IPv4 addresses (9.59% of IPv4)")
    await expect(about).toContainText("+12 −3 at the last change")
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "Edit FireHOL level 1" }).click()
    await expect(page.getByRole("region", { name: "About FireHOL level 1" })).toContainText(
      "daily · failing (3 tries) · stale",
    )
  })

  test("a list's preview names this server's networks, open sessions and geography", async ({
    page,
  }) => {
    const mutations: Mutation[] = []
    await mockNetwork(page, mutations, { overrides })
    await answer(
      page,
      "/network/protection/preview",
      {
        valid: true,
        networks: 2,
        coverage: {
          ipv4Addresses: 65_792,
          ipv4Share: 0.0000153,
          ipv6Slash48s: 0,
          ipv4Networks: 2,
          ipv6Networks: 0,
        },
        sources: [],
        trustedOverlap: ["100.64.0.0/10 (trusted)"],
        localOverlap: [{ network: "172.17.0.0/16", what: "the network of docker0" }],
        connections: { tracked: 4, sources: 2, sample: ["198.51.100.9"], truncated: false },
        impacts: [
          {
            severity: "warning",
            kind: "local",
            message:
              "172.17.0.0/16 is the network of docker0; traffic from it would be refused before anything answers.",
          },
          {
            severity: "info",
            kind: "connections",
            message:
              "4 connections from 2 of these sources are open now. They continue: a list refuses new connections only.",
          },
        ],
      },
      mutations,
    )
    await page.goto("/network/protection")
    await page.getByRole("button", { name: "New blocklist" }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByRole("button", { name: /Addresses I type/ }).click()
    await dialog.getByLabel("Addresses and networks").fill("172.17.0.0/16\n198.51.100.0/24")
    await dialog.getByRole("button", { name: "Preview what it blocks" }).click()
    const preview = dialog.getByRole("region", { name: "What saving would block" })
    await expect(preview.getByText("the network of docker0")).toBeVisible()
    await expect(preview.getByText(/4 connections from 2 of these sources/)).toBeVisible()
    await expect(preview.getByText("Keeps passing: 100.64.0.0/10 (trusted).")).toBeVisible()
    expect(mutations.filter((m) => m.path === "/network/protection/blocklists")).toEqual([])
    // A country list explains what its geography is before anything is fetched.
    await dialog.getByRole("button", { name: /Countries/ }).click()
    await dialog.getByRole("searchbox", { name: "Search countries" }).fill("china")
    await dialog.getByRole("checkbox", { name: /China/ }).click()
    await expect(dialog.getByText("Approximate geography.")).toBeVisible()
  })

  test("open sessions from a listed network are counted, then ended on confirmation", async ({
    page,
  }) => {
    const mutations: Mutation[] = []
    await mockNetwork(page, mutations, { overrides })
    await answer(
      page,
      "/network/protection/sessions/preview",
      {
        network: "198.51.100.0/24",
        blocklist: "Scanners I found",
        connections: { tracked: 3, sources: 2, sample: ["198.51.100.9"], truncated: false },
        basis: "Ending a session removes its connection-tracking entry.",
      },
      mutations,
    )
    await page.goto("/network/protection")
    await page.getByRole("button", { name: "Edit China and Russia" }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog.getByText("Where it came from")).toBeVisible()
    const sessions = dialog.getByRole("region", { name: "Open sessions" })
    await sessions.getByLabel("Network").fill("198.51.100.0/24")
    await expect(sessions.getByRole("button", { name: "End them" })).toBeDisabled()
    await sessions.getByRole("button", { name: "Count sessions" }).click()
    await expect(sessions.getByText(/3 open from 2 addresses/)).toBeVisible()
    await sessions.getByRole("button", { name: "End them" }).click()
    await page
      .getByRole("dialog")
      .filter({ hasText: "End the open sessions" })
      .getByRole("button", { name: "End sessions" })
      .click()
    await expect
      .poll(() => mutations.find((m) => m.path === "/network/protection/sessions/revoke")?.body)
      .toEqual({ network: "198.51.100.0/24", blocklistId: 1 })
  })

  test("exceptions list what they let through and a new one says why and until when", async ({
    page,
  }) => {
    const mutations: Mutation[] = []
    await open(page, "/network/protection", mutations)
    await expect(
      page.locator("#exceptions").getByText("120 let through").filter({ visible: true }),
    ).toBeVisible()
    await expect(page.getByText(/Partner monitoring · FireHOL level 1 · made by/)).toBeVisible()
    // A phone says it at the head of the row's second line, a desk in a column.
    await expect(page.getByText(/^Ends .* from now$/).filter({ visible: true })).toBeVisible()
    await page.getByRole("button", { name: "New exception" }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByLabel("Address or network").fill("203.0.113.40")
    await dialog.getByLabel("Why").fill("Vendor support session")
    await dialog.getByRole("button", { name: "Make exception" }).click()
    await expect.poll(() => mutations.length).toBe(1)
    const body = mutations[0].body as Record<string, string>
    expect(mutations[0].path).toBe("/network/protection/exceptions")
    expect({ ...body, expiresAt: undefined }).toEqual({
      address: "203.0.113.40",
      scope: "all",
      reason: "Vendor support session",
      expiresAt: undefined,
    })
    // A day from now, to the second, in UTC.
    expect(body.expiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    const hours = (Date.parse(body.expiresAt) - Date.now()) / 3_600_000
    expect(hours).toBeGreaterThan(23.9)
    expect(hours).toBeLessThan(24.1)
  })

  test("a stale kept address is said, and confirming it records a review", async ({ page }) => {
    const mutations: Mutation[] = []
    await open(page, "/network/protection", mutations)
    await expect(page.getByText("1 kept address is stale")).toBeVisible()
    await expect(
      page.getByText(/Old office · kept by operator · no sign-in seen in 90 days/),
    ).toBeVisible()
    await page.getByRole("button", { name: "198.51.100.23 actions" }).click()
    await page.getByRole("menuitem", { name: "Confirm still needed" }).click()
    await expect.poll(() => mutations.length).toBe(1)
    expect(mutations[0]).toEqual({
      method: "PUT",
      path: "/network/protection/trusted",
      body: { address: "198.51.100.23", reason: "Old office", expiresAt: "", confirm: true },
    })
  })

  test("a service profile fills a new limit and a limit shows what is open now", async ({
    page,
  }) => {
    const mutations: Mutation[] = []
    await open(page, "/network/protection", mutations)
    await page.getByRole("button", { name: "New limit" }).click()
    let dialog = page.getByRole("dialog")
    await dialog.getByRole("button", { name: /Exposed database/ }).click()
    await expect(dialog.getByLabel("Name")).toHaveValue("Exposed database")
    await expect(dialog.getByLabel("Open at once, everyone")).toHaveValue("200")
    await dialog.getByRole("button", { name: "Make limit" }).click()
    await expect.poll(() => mutations.length).toBe(1)
    expect(mutations[0].body).toEqual({
      name: "Exposed database",
      protocol: "tcp",
      ports: "5432",
      rate: 30,
      per: "minute",
      burst: 10,
      perSource: true,
      maxConnections: 20,
      globalConnections: 200,
      profile: "database",
      action: "reject",
    })
    await page.getByRole("button", { name: "Edit Website" }).click()
    dialog = page.getByRole("dialog")
    await expect(dialog.getByRole("region", { name: "Open now" })).toContainText(
      "4,020 connections to 443 of 5,000 allowed for everyone",
    )
    await expect(page.getByText(/tracking 41 sources/)).toBeVisible()
  })

  test("the connection table panel says what points at a cause", async ({ page }) => {
    await open(page, "/network/protection?tab=table")
    const panel = page.getByLabel("Connection table pressure")
    await expect(panel.getByText(/Half-open TCP connections are a large share/)).toBeVisible()
    await expect(panel.getByText("198.51.100.77 holds 3600 entries (31%).")).toBeVisible()
    await expect(panel.getByRole("region", { name: "By state" })).toContainText("tcp SYN_RECV")
    await expect(panel.getByText("since boot 12 dropped · 3 early-dropped")).toBeVisible()
  })

  test("a read-only reader never asks for the connection table", async ({ page }) => {
    let asked = false
    await mockNetwork(page, [], {
      overrides,
      session: { ...admin, capabilities: ["read"] },
    })
    await page.route("**/api/v1/network/protection/pressure", (route) => {
      asked = true
      return json(route, pressure)
    })
    await page.goto("/network/protection?tab=table")
    await expect(page.locator("#limits").getByRole("button", { name: "Open SSH" })).toBeVisible()
    expect(asked).toBe(false)
    // Its view is not offered, and its address opens the overview instead.
    await openPageViews(page)
    await expect(page.getByRole("tab", { name: "Kernel" })).toBeVisible()
    await expect(page.getByRole("tab", { name: "Connection table" })).toHaveCount(0)
    await expect(page.getByLabel("Connection table pressure")).toHaveCount(0)
  })

  test("a workload profile stages its values and per-interface values are shown", async ({
    page,
  }) => {
    await open(page, "/network/protection?tab=kernel")
    await page.getByRole("combobox", { name: "Stage a workload profile" }).click()
    await page.getByRole("option", { name: "VPN or container gateway" }).click()
    const bar = page.getByRole("region", { name: "Save changes" })
    // Of its four values two differ from what runs: the table size and the backlog,
    // and new-interface filtering (running Off).
    await expect(bar).toContainText("3 unsaved changes")
    const devices = page.getByRole("list", { name: "Per-interface values" })
    await expect(
      devices.getByText(/device Strict, all Off/).filter({ visible: true }),
    ).toBeVisible()
  })
})

for (const area of ["gateway", "protection"]) {
  test(`${area} keeps row subjects operable at twice the text size`, async ({ page }) => {
    await open(page, `/network/${area}`)
    await loaded(page)
    await doubleNetworkText(page)
    await expectNetworkSubjects(page)
    const edits = page.getByRole("button", { name: /^Edit / })
    for (const edit of [edits.first(), edits.last()]) {
      await edit.focus()
      await edit.press("Enter")
      await expect(page.getByRole("dialog")).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(page.getByRole("dialog")).toHaveCount(0)
    }
  })
}

test("every period fits in a limit without squeezing the connection or burst fields", async ({
  page,
}) => {
  await open(page, "/network/protection")
  await page.getByRole("button", { name: "New limit" }).click()
  const dialog = page.getByRole("dialog")
  const period = dialog.getByRole("radio", { name: "a second" })
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await period.scrollIntoViewIfNeeded()
    const burst = await dialog.getByLabel("Burst", { exact: true }).boundingBox()
    const choice = await period.boundingBox()
    expect(choice!.y).toBeGreaterThanOrEqual(burst!.y + burst!.height)
    for (const name of ["a second", "a minute", "an hour"]) {
      const option = dialog.getByRole("radio", { name })
      await option.click()
      await expect(option).toBeChecked()
      await expectTextFits(option)
    }
  }
})

for (const width of [320, 1280]) {
  test.describe(`NAT translations at ${width}px`, () => {
    test.use({ hasTouch: width === 320, viewport: { width, height: 800 } })

    for (const mode of ["snat", "nptv6"] as const) {
      test(`${mode} reviews and submits only its active addresses`, async ({ page }) => {
        const mutations: Mutation[] = []
        await open(page, "/network/gateway", mutations)
        await page.getByRole("button", { name: "Share a network" }).click()
        const sheet = page.getByRole("dialog", { name: "Share a network out" })
        const share = sheet.getByRole("button", { name: "Share network", exact: true })
        const source = sheet.getByLabel("Network", { exact: true })
        const effect = sheet.locator("dl[aria-label=Translation]")
        const saves = () => mutations.filter((m) => m.path !== "/network/gateway/preview")
        await sheet.getByLabel("Name", { exact: true }).fill("Lab traffic")
        await source.fill("10.30.0.0/24")
        await sheet.getByLabel("Leaves through").click()
        await page.getByRole("option", { name: "ens3" }).click()
        await sheet.getByRole("button", { name: /A fixed address/ }).click()
        await expect(share).toBeDisabled()
        await sheet.getByLabel("Address", { exact: true }).fill("203.0.113.20")
        await sheet.getByLabel("Only to these destinations").fill("192.0.2.0/24")
        await expect(effect).toContainText(
          "IPv4 on ens3 · 10.30.0.0/24 → 203.0.113.20 · outbound, only to 192.0.2.0/24",
        )
        if (mode === "nptv6") {
          await sheet.getByRole("button", { name: /IPv6 prefix/ }).click()
          await expect(share).toBeDisabled()
          await expect(sheet.getByLabel("Address", { exact: true })).toHaveCount(0)
          await expect(sheet.getByLabel("Only to these destinations")).toHaveCount(0)
          await source.fill("fd42:1:2::/48")
          await sheet.getByLabel("Public IPv6 network").fill("2001:db8:3::/48")
          await expect(effect).toContainText(
            "IPv6 on ens3 · fd42:1:2::/48 ↔ 2001:db8:3::/48 · both directions",
          )
        }
        await expect(share).toBeInViewport({ ratio: 1 })
        expect(saves()).toEqual([])
        await share.click()
        await expect(sheet).toBeHidden()
        expect(saves()).toEqual([
          {
            method: "POST",
            path: "/network/gateway/nat",
            body: {
              name: "Lab traffic",
              interface: "ens3",
              mode,
              source: mode === "snat" ? "10.30.0.0/24" : "fd42:1:2::/48",
              toAddress: mode === "snat" ? "203.0.113.20" : "",
              translated: mode === "nptv6" ? "2001:db8:3::/48" : "",
              destinations: mode === "snat" ? ["192.0.2.0/24"] : [],
            },
          },
        ])
      })
    }
  })
}
