import { expect, test, type Page } from "@playwright/test"
import { expectPane, tabBar } from "./phone-frame"
import { json, user } from "./host-fixture"
import { expectGlassBudget } from "./live-glass"
import { heldResponse } from "./progress-recording"
import {
  BRIDGE,
  computers,
  ENGINE,
  PEERS,
  instruction,
  mockSession,
  mockRemoteDesktop,
  overview,
  OFFICE,
  MAC,
  PAIRED,
  streamView,
} from "./remote-desktop-fixture"
import { forgetCode } from "./missing-code"
import { risen } from "./risen"
import { expectPressBox } from "./press-box"
import { colouredPills } from "./coloured-pills"
import { expectNamedByItsWords } from "./named-by-words"
import { navigationButton } from "./navigation-button"

/** The computers' rows, in the list under the picture. */
const computerRows = (page: Page) =>
  page.getByRole("list", { name: "Computers" }).locator("[data-slot=choice-row]")

test("enlarged computer cards keep the name, state and missing account legible", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 770 })
  await mockRemoteDesktop(page)
  await page.goto("/remote-desktop")
  await page.addStyleTag({ content: "html{font-size:200% !important}" })
  const mac = computerRows(page).filter({ hasText: "studio-mac" })
  const line = mac.locator("[data-slot=computer-line]")
  await expect(line).toBeVisible()
  await risen(page)
  await page.evaluate(() => document.fonts.ready)
  for (const width of [320, 390, 640, 844]) {
    await page.setViewportSize({ width, height: 770 })
    await expect(line).toBeVisible()
    await expect(line).toContainText("Not answering")
    await expect(line).toContainText("no account saved")
    for (const part of [
      mac.getByText("studio-mac", { exact: true }),
      line.locator("[data-slot=status]"),
      line.locator(":scope > span:last-child"),
    ]) {
      await expect(part).toBeVisible()
      expect(await part.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    }
  }
})

test("enlarged tailnet entries show which desktop Add will open", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 770 })
  await mockRemoteDesktop(page)
  await page.goto("/remote-desktop")
  await page.addStyleTag({ content: "html{font-size:200% !important}" })
  const peer = page
    .getByRole("list", { name: "Desktops on the tailnet" })
    .getByRole("listitem")
    .filter({ hasText: "workshop-pc" })
  for (const line of [
    peer.getByText("workshop-pc", { exact: true }),
    peer.locator("p").filter({ hasText: "100.101.12.10" }),
  ]) {
    await expect(line).toBeVisible()
    expect(await line.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  const add = peer.getByRole("link", { name: "Add workshop-pc" })
  await add.scrollIntoViewIfNeeded()
  await expectPressBox(add)
  await expect(add).toHaveAttribute("href", /\?peer=n06$/)
})

test("the overview opens on the computers as cards, with no picture, tiles or arrows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockRemoteDesktop(page)
  await page.goto("/remote-desktop")

  // The identity line is laid out as a project's header: the verdict beside
  // the name, one command at the end and the rest in the menu after it. How
  // many are ready is the verdict's and how many there are the section's,
  // not facts as well.
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity).toHaveAttribute("data-layout", "project")
  await expect(identity).toContainText("Remote Desktop")
  await expect(identity).toContainText("1 session open")
  await expect(identity).not.toContainText("4 computers")
  await expect(identity).toContainText("over Tailscale")
  await expect(identity).not.toContainText("ready now")
  await expect(identity).not.toContainText("nothing open to the internet")
  await expect(identity.getByRole("link", { name: "Add a computer" })).toHaveAttribute(
    "href",
    "/remote-desktop/new",
  )
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)

  // No picture of how a session travels (the operator, 11 Dec 2026): what it
  // drew is the cards' words and the line's facts.
  await expect(page.locator("[data-slot=computer-picture]")).toHaveCount(0)
  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
  await expect(page.getByText("This browser")).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Time on each" })).toHaveCount(0)

  const section = page.getByRole("region", { name: "Computers" })
  await expect(section.locator("[data-slot=panel-header]")).toContainText("4 computers")
  await expect(section.locator("[data-slot=panel-header]")).not.toContainText("ready")

  // A computer is one card: its system's mark, its name over the ways in and
  // where the dashboard signs in, its state over its line, and its round
  // trip over its path.
  const rows = computerRows(page)
  await expect(rows).toHaveCount(4)
  const office = rows.filter({ hasText: "office-pc" })
  await expect(office.getByRole("img", { name: "Windows" })).toBeVisible()
  await expect(office).toContainText("Remote Desktop · operator@office-pc:3389")
  await expect(office.locator("[data-slot=computer-state]")).toHaveAttribute("data-state", "live")
  // The fixture's clock is read when its worker starts, so "ten minutes" is
  // longer by however long the worker has run.
  await expect(office.locator("[data-slot=computer-state]")).toHaveText(/^In a sessionfor \d+[mh]$/)
  await expect(office.locator("[data-slot=computer-trip]")).toHaveText("43 msdirect")
  // The card is the press: its name opens the screen, and nothing else in it
  // says so again, neither an arrow nor a Connect button.
  await expect(office.getByRole("link", { name: "Connect to office-pc" })).toHaveAttribute(
    "href",
    `/remote-desktop/${OFFICE}`,
  )
  await expect(page.locator("[data-slot=choice-row] span.shrink-0 > svg")).toHaveCount(0)
  await expect(page.getByRole("link", { name: /^Connect$/ })).toHaveCount(0)

  // Paired with Sunshine, the Mac opens in Stream and says so first; what is
  // not saved is said where the session would stop to ask for it.
  const mac = rows.filter({ hasText: "studio-mac" })
  await expect(mac.getByRole("img", { name: "macOS" })).toBeVisible()
  await expect(mac).toContainText("Stream and Screen Sharing · studio-mac:5900 · no account saved")
  await expect(mac.locator("[data-slot=computer-state]")).toHaveText("Not answeringnever used")
  await expect(mac.locator("[data-slot=computer-trip]")).toHaveText("")
  // An offline computer says when the tailnet last saw it.
  await expect(
    rows.filter({ hasText: "kids-laptop" }).locator("[data-slot=computer-state]"),
  ).toHaveText(/^Offlineseen \d+h ago$/)
  await expect(rows.filter({ hasText: "gaming-pc" })).toContainText(
    "Remote Desktop · operator@gaming-pc:3389",
  )

  // A desktop on the tailnet that is not added yet is one press from the
  // flow; the phone on the same tailnet is not offered.
  const tailnet = page.getByRole("list", { name: "Desktops on the tailnet" })
  await expect(tailnet.getByRole("link", { name: "Add workshop-pc" })).toHaveAttribute(
    "href",
    "/remote-desktop/new?peer=n06",
  )
  await expect(tailnet).not.toContainText("phone")
  // Under the computers here, so a card keeps its whole line ("no account
  // saved" was cut off it with a column beside); beside them on a wide screen.
  const boxes = () =>
    Promise.all([
      section.boundingBox(),
      page.getByRole("region", { name: "On your tailnet" }).boundingBox(),
    ])
  const [under, below] = await boxes()
  expect(below!.y).toBeGreaterThan(under!.y + under!.height)
  await expect
    .poll(() =>
      mac
        .locator("[data-slot=computer-ways]")
        .evaluate((line) => line.scrollWidth <= line.clientWidth),
    )
    .toBe(true)
  await page.setViewportSize({ width: 1600, height: 900 })
  await expect
    .poll(async () => {
      const [computersBox, tailnetBox] = await boxes()
      return (
        tailnetBox!.x > computersBox!.x + computersBox!.width &&
        Math.round(tailnetBox!.y) === Math.round(computersBox!.y)
      )
    })
    .toBe(true)
})

for (const width of [1280, 390]) {
  test(`every computer's row is one height at ${width}px, whatever it has to say`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const [office, gaming, laptop, mac] = computers() as Record<string, unknown>[]
    await mockRemoteDesktop(page, {
      overview: overview({
        computers: [
          office,
          // Nothing saved to sign in with, a relayed path and a long name.
          {
            ...gaming,
            name: "gaming-pc-in-the-attic-with-a-very-long-name",
            username: "",
            hasPassword: false,
            peer: { ...(gaming.peer as object), direct: false, relay: "fra" },
          },
          laptop,
          mac,
          // The probe's own reason, which the row keeps for its tooltip.
          {
            ...mac,
            id: "0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e",
            name: "render-box",
            os: "linux",
            streamHostId: 0,
            reach: { state: "closed", error: "timeout", checkedAt: 0 },
          },
        ],
      }),
    })
    await page.goto("/remote-desktop")
    const rows = computerRows(page)
    await expect(rows).toHaveCount(5)
    await risen(page)
    const boxes = await rows.evaluateAll((items) =>
      items.map((item) => {
        const box = item.getBoundingClientRect()
        return { top: Math.round(box.top), height: Math.round(box.height) }
      }),
    )
    expect(new Set(boxes.map((box) => box.height)).size).toBe(1)
    // Each row starts where the one before it ends, a gap apart: none grew.
    const steps = boxes.slice(1).map((box, index) => box.top - boxes[index].top)
    expect(new Set(steps).size).toBe(1)

    const unsaved = rows.filter({ hasText: "gaming-pc-in-the-attic" })
    await expect(unsaved.getByText("no account saved, no password saved").first()).toBeAttached()
    await expect(
      rows.filter({ hasText: "render-box" }).getByRole("img", { name: "Linux" }),
    ).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )

    if (width === 390) {
      // No room for the columns: the state and the reading are the second
      // line, what is not saved takes the reading's place, and the row is
      // the press that opens the screen.
      await expect(rows.first().locator("[data-slot=computer-state]")).toBeHidden()
      await expect(rows.first().locator("[data-slot=computer-line]")).toHaveText(
        /^In a session· for \d+[mh]$/,
      )
      await expect(rows.first().locator("[data-slot=computer-line]")).toBeVisible()
      // The round trip ends the name's line.
      await expect(rows.first()).toContainText("43 ms")
      await expect(unsaved.locator("[data-slot=computer-line]")).toHaveText(
        "Ready· no account saved, no password saved",
      )
      await rows.first().getByRole("link", { name: "Connect to office-pc" }).click()
      await expect(page).toHaveURL(new RegExp(`/remote-desktop/${OFFICE}$`))
    } else {
      await expect(unsaved.locator("[data-slot=computer-state]")).toHaveText("Readyused 1d ago")
      await expect(unsaved.locator("[data-slot=computer-trip]")).toHaveText("43 msrelay fra")
      await expect(
        rows.filter({ hasText: "render-box" }).locator("[data-slot=computer-state]"),
      ).toHaveAttribute("title", "VNC is not answering (timeout)")
    }
  })

  test(`the identity line is in one place while the computers are read and after, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockRemoteDesktop(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/remote-desktop/", async (route) => {
      await held
      await route.fallback()
    })
    await page.goto("/remote-desktop")
    const identity = page.locator("[data-slot=host-identity]")
    const command = identity.getByRole("link", { name: "Add a computer" })
    await expect(page.getByRole("status", { name: "Loading Remote Desktop" })).toBeVisible()
    await risen(page)
    const place = async () => {
      const [line, button] = [await identity.boundingBox(), await command.boundingBox()]
      return { x: line!.x, y: line!.y, command: { x: button!.x, y: button!.y } }
    }
    const loading = await place()
    release()
    await expect(identity).toContainText("1 session open")
    await risen(page)
    expect(await place()).toEqual(loading)
  })
}

for (const width of [320, 390]) {
  test(`on a ${width}px phone every fact the keyboard reaches on the identity line is on screen`, async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width, height: 800 })
    await mockRemoteDesktop(page)
    await page.goto("/remote-desktop")
    const line = page.locator("[data-slot=host-identity]")
    await expect(line).toContainText("1 session open")
    await risen(page)
    // Each control in the facts, and whether the line's clip shows it.
    const controls = await line.evaluate((root) => {
      const facts = [...root.querySelectorAll<HTMLElement>("[data-slot=fact]")]
      const box = facts[0].closest("[data-slot=fact-line]")!.parentElement!.getBoundingClientRect()
      return [...root.querySelectorAll<HTMLElement>("[data-slot=fact] :is(a, button)")].map(
        (control, index) => {
          control.dataset.probe = String(index)
          const at = control.getBoundingClientRect()
          return {
            name: control.textContent!.trim(),
            shown: at.height > 0 && at.top >= box.top - 1 && at.bottom <= box.bottom + 1,
          }
        },
      )
    })
    expect(controls.length).toBeGreaterThan(0)

    // Every Tab stop from the top of the page until the focus is past the line.
    const reached = new Set<string>()
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    for (let step = 0; step < 30; step++) {
      await page.keyboard.press("Tab")
      const at = await line.evaluate((root) => {
        const focused = document.activeElement as HTMLElement | null
        if (!focused || focused === document.body) return { past: false }
        const past =
          !root.contains(focused) &&
          Boolean(root.compareDocumentPosition(focused) & Node.DOCUMENT_POSITION_FOLLOWING)
        return { probe: focused.dataset.probe, past }
      })
      if (at.probe !== undefined) reached.add(controls[Number(at.probe)].name)
      if (at.past) break
    }
    for (const control of controls)
      expect(reached.has(control.name), `${control.name} is a Tab stop`).toBe(control.shown)
    // With the computers counted in the section's head rather than here, the
    // narrowest phone has room for the link to the tailnet too.
    expect(controls.find((control) => control.name === "over Tailscale")?.shown).toBe(true)
  })
}

test("Docker not answering is Docker's own screen with its step, never the client's sentence", async ({
  page,
}) => {
  const said =
    "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?"
  const { state } = await mockRemoteDesktop(page, {
    overview: overview({
      engine: { ...ENGINE, state: "unavailable", address: undefined, error: said },
    }),
  })
  let up = false
  let started = 0
  await page.route("**/api/v1/docker/ping", (route) =>
    json(route, up ? { available: true } : { available: false, error: said }),
  )
  await page.route("**/api/v1/systemd/docker.service", (route) =>
    json(route, {
      unit: {
        name: "docker.service",
        description: "Docker Application Container Engine",
        loadState: "loaded",
        activeState: up ? "active" : "inactive",
        subState: up ? "running" : "dead",
        unitFileState: "enabled",
      },
    }),
  )
  await page.route("**/api/v1/systemd/docker.service/start", (route) => {
    started += 1
    up = true
    state.overview = overview()
    return json(route, {})
  })
  await page.goto("/remote-desktop")

  const docker = page.locator("[data-slot=missing-thing][data-thing=docker]")
  await expect(docker).toHaveAttribute("data-size", "block")
  await expect(docker).toContainText("Docker is stopped")
  // The daemon's own words are one press away, and nowhere before that.
  await expect(page.getByText("Is the docker daemon running?")).toBeHidden()
  // The computers are still listed under it.
  await expect(computerRows(page)).toHaveCount(4)

  await docker.getByRole("button", { name: "Start Docker" }).click()
  await expect.poll(() => started).toBe(1)
  await expect(docker).toHaveCount(0)
  await expect(page.locator("[data-slot=host-identity]")).not.toContainText("Engine not running")
})

test("an engine that is stopped starts from the page, and one shadowed by another container says where to look", async ({
  page,
}) => {
  const { calls, state } = await mockRemoteDesktop(page, {
    overview: overview({ engine: { ...ENGINE, state: "stopped", address: undefined } }),
  })
  await page.goto("/remote-desktop")
  const engine = page.locator("[data-slot=missing-thing][data-thing=guacamole]")
  await expect(engine).toContainText("The Remote Desktop engine is stopped")
  await expect(engine).toContainText("Your computers and their sign-ins are kept.")
  await engine.getByRole("button", { name: "Start the engine" }).click()
  await expect.poll(() => calls.installs).toBe(1)
  await expect(engine).toHaveCount(0)

  state.overview = overview({
    engine: {
      ...ENGINE,
      state: "foreign",
      address: undefined,
      error: "a container named just-dashboard-guacd exists that the dashboard did not create",
    },
  })
  await page.reload()
  await expect(engine).toContainText("Another container has the engine's name")
  await expect(engine.getByRole("link", { name: "Open Containers" })).toHaveAttribute(
    "href",
    "/docker/containers",
  )
  await expect(page.getByText("exists that the dashboard did not create")).toBeHidden()
})

test("a server without the engine opens on the install, which runs as a job", async ({ page }) => {
  const { calls } = await mockRemoteDesktop(page, {
    overview: overview({
      engine: { ...ENGINE, state: "missing", pulled: false, address: undefined },
      computers: [],
      sessions: [],
    }),
  })
  await page.goto("/remote-desktop")
  await expect(page.getByText("Control your computers from here")).toBeVisible()
  await page.getByRole("button", { name: "Install Remote Desktop" }).click()
  // The job's console is up only until the job succeeds and the overview
  // reads the engine running, which on a loaded machine can be one frame.
  await expect.poll(() => calls.installs).toBe(1)
  await expect(page.getByText("Control your computers from here")).toBeHidden()
})

test("Enter address follows typing until renamed and returns to the computer list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await mockRemoteDesktop(page)
  await page.goto("/remote-desktop/new")
  const manual = page.getByRole("button", { name: "Enter address" })
  await manual.click()
  const address = page.getByRole("textbox", { name: "Address" })
  const name = page.getByRole("textbox", { name: "Name" })
  await address.pressSequentially("desk.local")
  await expect(name).toHaveValue("desk.local")
  await name.fill("Home office")
  await address.fill("office.local")
  await expect(name).toHaveValue("Home office")
  await page.getByRole("button", { name: "Back", exact: true }).click()
  await expect(page.getByRole("button", { name: "Add workshop-pc" })).toBeVisible()
  await manual.click()
  await expect(address).toHaveValue("office.local")
  await expect(name).toHaveValue("Home office")
})

test("a manual address without peers can revisit sign-in before saving or connecting", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { calls } = await mockRemoteDesktop(page, {
    overview: overview({
      tailnet: { ...overview().tailnet, peers: [] },
    }),
  })
  let connected = false
  await page.routeWebSocket(/\/api\/v1\/remote-desktop\/computers\/[^/]+\/session/, () => {
    connected = true
  })
  await page.goto("/remote-desktop/new")
  await page.getByRole("button", { name: "Enter address" }).click()
  await page.getByRole("textbox", { name: "Address" }).fill("desk.local")
  const next = page.getByRole("button", { name: "Continue" })
  await next.click()
  await expect(page.getByRole("heading", { level: 1 })).toContainText("desk.local")
  await next.click()
  await page.getByLabel("Username").fill("operator")
  await page.getByRole("button", { name: "Back", exact: true }).click()
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Turn on Remote Desktop on desk.local",
  )
  await next.click()
  await expect(page.getByLabel("Username")).toHaveValue("operator")
  await expect(page.getByRole("button", { name: "Save and connect" })).toBeEnabled()
  expect(calls.added).toEqual([])
  expect(connected).toBe(false)
})

test("adding a tailnet PC says where Remote Desktop is, waits for the port and saves the sign-in", async ({
  page,
}) => {
  let open = false
  const { calls } = await mockRemoteDesktop(page, { probeOpen: () => open })
  await page.goto("/remote-desktop/new")
  await expect(
    page.getByRole("heading", { level: 1, name: "Which computer do you want to reach?" }),
  ).toBeVisible()
  await page.getByRole("button", { name: "Add workshop-pc" }).click()

  await expect(
    page.getByRole("heading", { level: 1, name: "Turn on Remote Desktop on workshop-pc" }),
  ).toBeVisible()
  await expect(page.getByText("Settings › System › Remote Desktop")).toBeVisible()
  await expect(
    page.getByRole("status").filter({ hasText: "Waiting for Remote Desktop" }),
  ).toContainText("workshop-pc:3389")
  open = true
  await expect(page.getByRole("status").filter({ hasText: "answers on port" })).toContainText(
    "41 ms",
    { timeout: 10_000 },
  )

  // Windows Home is reached over VNC, on its own port.
  await page.getByRole("radio", { name: "Home" }).click()
  await expect(page.getByText("Install TightVNC")).toBeVisible()
  await page.getByRole("radio", { name: "Pro or Enterprise" }).click()
  await page.getByRole("button", { name: "Continue" }).click()

  await page.getByLabel("Username").fill("operator@outlook.com")
  await page.getByLabel("Password").fill("correct horse")
  await page.getByRole("button", { name: "Save and connect" }).click()
  await expect(page).toHaveURL(/\/remote-desktop\/0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e$/)
  expect(calls.added).toEqual([
    {
      name: "workshop-pc",
      os: "windows",
      host: "workshop-pc",
      protocol: "rdp",
      port: 3389,
      username: "operator@outlook.com",
      domain: "",
      password: "correct horse",
      security: "",
      layout: "",
      peerId: "n06",
      gfx: false,
    },
  ])
  expect(calls.probes).toContain("workshop-pc:3389")
})

test("a session draws the screen the tunnel sends and offers the keys a browser keeps", async ({
  page,
}) => {
  await mockRemoteDesktop(page)
  let opened = ""
  await page.routeWebSocket(
    /\/api\/v1\/remote-desktop\/computers\/[0-9a-f]+\/session/,
    (socket) => {
      opened = socket.url()
      socket.send(instruction("", "6b1e3b54-6f2c-4d55-a0a2-5c7cf1c4b8d9"))
      socket.send(
        instruction("size", "0", "1280", "720") +
          instruction("cfill", "14", "0", "40", "90", "160", "255") +
          instruction("rect", "0", "0", "0", "1280", "720") +
          instruction("sync", "1"),
      )
    },
  )
  await page.goto(`/remote-desktop/${OFFICE}`)
  await expect(page.getByRole("application", { name: "The screen of office-pc" })).toBeVisible()
  await expect(page.locator("[data-slot=remote-screen] canvas").first()).toBeAttached()
  await expect(page.getByRole("button", { name: "Keys" })).toBeVisible()
  await page.getByRole("button", { name: "Keys" }).click()
  await expect(page.getByRole("menuitem", { name: "Ctrl+Alt+Del" })).toBeVisible()
  await page.keyboard.press("Escape")
  expect(opened).toMatch(/width=\d+&height=\d+&dpi=\d+&timezone=/)

  // The rail moves between computers without leaving the session page.
  await expect(
    page.getByRole("navigation", { name: "Computers" }).getByRole("link", { name: /studio-mac/ }),
  ).toHaveAttribute("href", `/remote-desktop/${MAC}`)
})

test("a file the computer puts in the drive's Download folder arrives as a download", async ({
  page,
}) => {
  await mockRemoteDesktop(page)
  await page.routeWebSocket(
    /\/api\/v1\/remote-desktop\/computers\/[0-9a-f]+\/session/,
    (socket) => {
      socket.send(instruction("", "6b1e3b54-6f2c-4d55-a0a2-5c7cf1c4b8d9"))
      socket.send(instruction("size", "0", "1280", "720") + instruction("sync", "1"))
      // The client acknowledges the stream before guacd sends its data.
      socket.onMessage((message) => {
        if (String(message).startsWith("3.ack,1.7,")) {
          socket.send(instruction("blob", "7", btoa("invoice 4471")) + instruction("end", "7"))
        }
      })
      setTimeout(() => socket.send(instruction("file", "7", "text/plain", "invoice.txt")), 500)
    },
  )
  await page.goto(`/remote-desktop/${OFFICE}`)
  const download = await page.waitForEvent("download")
  expect(download.suggestedFilename()).toBe("invoice.txt")
  await expect(page.getByRole("complementary", { name: "Session" })).toContainText("invoice.txt")
})

test("a Mac that asks for its account is answered from the page, and the answer is saved", async ({
  page,
}) => {
  const { calls } = await mockRemoteDesktop(page)
  const sent: string[] = []
  await page.routeWebSocket(
    /\/api\/v1\/remote-desktop\/computers\/[0-9a-f]+\/session/,
    (socket) => {
      socket.onMessage((message) => sent.push(String(message)))
      socket.send(instruction("", "6b1e3b54-6f2c-4d55-a0a2-5c7cf1c4b8d9"))
      setTimeout(() => socket.send(instruction("required", "username", "password")), 200)
    },
  )
  await page.goto(`/remote-desktop/${MAC}?mode=control`)
  await expect(page.getByText("Sign in to studio-mac")).toBeVisible()
  await page.getByLabel("Mac account name").fill("zoro")
  await page.getByLabel("Mac login password").fill("login-password")
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(page.getByText("Connecting to studio-mac…")).toBeVisible()
  await expect
    .poll(() => sent.some((m) => m.includes("4.argv,") && m.includes("8.username")))
    .toBe(true)
  await expect.poll(() => sent.some((m) => m.includes(btoa("zoro")))).toBe(true)
  await expect.poll(() => calls.updated.map((u) => u.id)).toEqual([MAC])
  expect(calls.updated[0].body).toMatchObject({ username: "zoro", password: "login-password" })
})

test("the screen's size is sent only once it is up, never while the computer signs in", async ({
  page,
}) => {
  await mockRemoteDesktop(page)
  const sent: string[] = []
  let up: (() => void) | undefined
  await page.routeWebSocket(
    /\/api\/v1\/remote-desktop\/computers\/[0-9a-f]+\/session/,
    (socket) => {
      socket.onMessage((message) => sent.push(String(message)))
      socket.send(instruction("", "6b1e3b54-6f2c-4d55-a0a2-5c7cf1c4b8d9"))
      up = () => socket.send(instruction("size", "0", "1280", "720") + instruction("sync", "1"))
    },
  )
  await page.goto(`/remote-desktop/${MAC}?mode=control`)
  await expect(page.getByText("Connecting to studio-mac…")).toBeVisible()
  const route = page.getByText(/^Through guacd on this server/)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(route).toBeHidden()
  await expect(page.getByText("Connecting to studio-mac…")).toBeVisible()
  await page.setViewportSize({ width: 1100, height: 760 })
  await expect(route).toBeVisible()
  // Fixed wait for a non-event: no size is sent before the screen is up.
  await page.waitForTimeout(1200)
  expect(sent.filter((m) => m.startsWith("4.size,"))).toEqual([])
  up?.()
  await expect(page.getByRole("application", { name: "The screen of studio-mac" })).toBeVisible()
  await expect.poll(() => sent.filter((m) => m.startsWith("4.size,")).length).toBeGreaterThan(0)
})

test("a refused session says what to check on the computer, in its words", async ({ page }) => {
  await mockRemoteDesktop(page)
  await page.routeWebSocket(
    /\/api\/v1\/remote-desktop\/computers\/[0-9a-f]+\/session/,
    (socket) => {
      socket.send(
        instruction("", "6b1e3b54-6f2c-4d55-a0a2-5c7cf1c4b8d9") +
          instruction("error", "Aborted. See logs.", "519"),
      )
      socket.close()
    },
  )
  await page.goto(`/remote-desktop/${MAC}?mode=control`)
  await expect(page.getByText("studio-mac is not answering")).toBeVisible()
  await expect(page.getByText("Screen Sharing is turned on")).toBeVisible()
  await expect(page.getByRole("button", { name: "Connect again" })).toBeVisible()
})

test("removing a computer asks first and leaves the computer itself alone", async ({ page }) => {
  const { calls } = await mockRemoteDesktop(page)
  await page.goto("/remote-desktop")
  await page.getByRole("button", { name: "Actions for studio-mac" }).click()
  await page.getByRole("menuitem", { name: "Remove" }).click()
  await expect(page.getByRole("dialog", { name: "Remove studio-mac" })).toContainText(
    "Nothing changes on the computer itself",
  )
  // The files a session put in the computer's drive folder here go with it.
  await expect(page.getByRole("dialog", { name: "Remove studio-mac" })).toContainText(
    "the files its sessions left here",
  )
  await page
    .getByRole("dialog", { name: "Remove studio-mac" })
    .getByRole("button", { name: "Remove" })
    .click()
  await expect.poll(() => calls.deleted).toEqual([MAC])
})

test("a computer is edited from its row's menu, and the line's menu reads every computer again", async ({
  page,
}) => {
  const { calls } = await mockRemoteDesktop(page)
  let reads = 0
  page.on("request", (request) => {
    if (request.method() === "GET" && new URL(request.url()).pathname.endsWith("/remote-desktop/"))
      reads += 1
  })
  await page.goto("/remote-desktop")
  await page.getByRole("button", { name: "Actions for office-pc" }).click()
  await page.getByRole("menuitem", { name: "Edit" }).click()
  const dialog = page.getByRole("dialog", { name: "Edit office-pc" })
  await dialog.getByLabel("Name", { exact: true }).fill("front-desk")
  await dialog.getByRole("button", { name: "Save" }).click()
  await expect.poll(() => calls.updated.map((update) => update.id)).toEqual([OFFICE])
  expect(calls.updated[0].body).toMatchObject({ name: "front-desk", host: "office-pc" })
  await expect(dialog).toBeHidden()

  // A card's menu holds the ways in the card does not take: both modes by
  // name for a computer paired with Sunshine, its own first, and setting
  // Stream up for one that is not.
  await page.getByRole("button", { name: "Actions for studio-mac" }).click()
  await expect(page.getByRole("menuitem")).toHaveText([
    "Open in Stream",
    "Open in Control",
    "Edit",
    "Remove",
  ])
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)
  await page.getByRole("button", { name: "Actions for gaming-pc" }).click()
  await expect(page.getByRole("menuitem")).toHaveText(["Set up Stream", "Edit", "Remove"])
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)
  const before = reads
  await page
    .locator("[data-slot=host-identity]")
    .getByRole("button", { name: "More actions" })
    .click()
  await page.getByRole("menuitem", { name: "Check every computer again" }).click()
  await expect.poll(() => reads).toBeGreaterThan(before)
})

test("an account that may not administer the server is told so, with nothing to press", async ({
  page,
}) => {
  await mockRemoteDesktop(page)
  await page.route("**/api/v1/remote-desktop/", (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "forbidden", message: "system.admin is required" } }),
    }),
  )
  await page.goto("/remote-desktop")
  await expect(page.locator("[data-slot=needs-admin]")).toContainText(
    "Remote Desktop needs an administrator",
  )
  await expect(page.locator("[data-slot=error-state]")).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Add a computer" })).toHaveCount(0)
  await expect(page.locator("[data-slot=choice-row]")).toHaveCount(0)
})

test("an account without the capability is told so before anything is asked", async ({ page }) => {
  await mockRemoteDesktop(page)
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, {
      ...user,
      capabilities: user.capabilities.filter((capability) => capability !== "system.admin"),
    }),
  )
  let asked = 0
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/remote-desktop/") asked += 1
  })
  await page.goto("/remote-desktop")
  await expect(page.locator("[data-slot=needs-admin]")).toBeVisible()
  await expect(page.locator("[data-slot=choice-row]")).toHaveCount(0)
  expect(asked).toBe(0)
})

// The session's socket takes only the terminal's capability, but every read
// a session makes is the administrator's: a terminal-only account that opens
// a session's or the add flow's address is told what the overview tells it.
for (const path of [`/remote-desktop/${MAC}?mode=control`, "/remote-desktop/new"]) {
  test(`a terminal-only account at ${path.split("?")[0]} is told so and asks nothing`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockRemoteDesktop(page)
    await page.route("**/api/v1/auth/session", (route) =>
      json(route, {
        ...user,
        capabilities: user.capabilities.filter((capability) => capability !== "system.admin"),
      }),
    )
    const asked: string[] = []
    const note = (address: string) => {
      const { pathname } = new URL(address)
      if (pathname.startsWith("/api/v1/remote-desktop")) asked.push(pathname)
    }
    page.on("request", (request) => note(request.url()))
    page.on("websocket", (socket) => note(socket.url()))
    await page.goto(path)
    await expect(page.locator("[data-slot=needs-admin]")).toContainText(
      "Remote Desktop needs an administrator",
    )
    await expect(page.locator("[data-slot=held-session]")).toHaveCount(0)
    await expect(page.locator("[data-slot=error-state]")).toHaveCount(0)
    await page.waitForLoadState("networkidle")
    expect(asked).toEqual([])
    await tabBar(page).getByRole("link", { name: "Overview" }).click()
    await expect(page).toHaveURL(/\/$/)
  })
}

test("a phone can leave a session while the computers load and after the first read fails", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockRemoteDesktop(page)
  const message = "Computer inventory unavailable"
  const read = await heldResponse(
    page,
    "/remote-desktop/",
    { error: { code: "unavailable", message } },
    503,
    "GET",
  )
  await page.goto("/remote-desktop/4")
  await expect.poll(read.calls).toBeGreaterThan(0)
  const exit = tabBar(page).getByRole("link", { name: "Overview" })
  await expect(exit).toBeInViewport()
  read.release()
  await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible()
  await exit.click()
  await expect(page).toHaveURL(/\/$/)
})

for (const width of [640, 820]) {
  test(`a remote desktop card keeps the account warning visible at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1180 })
    const host = "studio-mac-for-video-editing-in-building-three.media.production.example.test"
    const rows = computers().map((row) => (row.id === MAC ? { ...row, host } : row))
    await mockRemoteDesktop(page, { overview: overview({ computers: rows }) })
    await page.goto("/remote-desktop")
    await expect(navigationButton(page)).toBeVisible()
    const mac = computerRows(page).filter({ hasText: "studio-mac" })
    const line = mac.locator("[data-slot=computer-ways]")
    await expect(line).toBeVisible()
    await risen(page)
    await page.evaluate(() => document.fonts.ready)
    const gap = line.locator("[data-slot=computer-gap]")
    await expect(gap).toHaveText(" · no account saved")
    const [lineBox, gapBox] = await Promise.all([line.boundingBox(), gap.boundingBox()])
    // The warning is whole and inside the line; the ways in are what give way.
    expect(gapBox!.x + gapBox!.width).toBeLessThanOrEqual(lineBox!.x + lineBox!.width + 0.5)
    expect(await gap.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect(
      await line
        .locator("span.truncate")
        .first()
        .evaluate((el) => el.scrollWidth > el.clientWidth),
    ).toBe(true)
  })
}

test("a server off the tailnet says so in the line and beside the computers", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockRemoteDesktop(page, {
    overview: overview({
      tailnet: { installed: true, running: false, peers: [], error: "tailscaled is stopped" },
    }),
  })
  await page.goto("/remote-desktop")
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity).toContainText("this server is off the tailnet")
  await expect(identity).not.toContainText("over Tailscale")
  const aside = page.getByRole("region", { name: "On your tailnet" })
  await expect(aside.locator("[data-slot=missing-thing][data-thing=tailscale]")).toContainText(
    "This server is off the tailnet",
  )
  await expect(aside.getByRole("link", { name: "Open Tailscale" })).toHaveAttribute(
    "href",
    "/network/vpn",
  )
  await expect(computerRows(page)).toHaveCount(4)
})

test("every desktop added leaves no tailnet column, and the computers take the width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const [, gaming] = computers() as Record<string, unknown>[]
  await mockRemoteDesktop(page, {
    overview: overview({
      computers: [gaming],
      sessions: [],
      tailnet: { installed: true, running: true, peers: [PEERS[1]] },
    }),
  })
  await page.goto("/remote-desktop")
  await expect(computerRows(page)).toHaveCount(1)
  await expect(page.getByRole("region", { name: "On your tailnet" })).toHaveCount(0)
  const [section, line] = await Promise.all([
    page.getByRole("region", { name: "Computers" }).boundingBox(),
    page.locator("[data-slot=host-identity]").boundingBox(),
  ])
  expect(Math.round(section!.width)).toBe(Math.round(line!.width))
  // Every computer is ready: the verdict says so without "All 1", and the
  // head how many there are.
  await expect(page.locator("[data-slot=host-identity]")).toContainText("Ready")
  await expect(page.locator("[data-slot=host-identity]")).not.toContainText("All 1")
  await expect(page.getByRole("region", { name: "Computers" })).toContainText("1 computer")
})

test("a read that fails after the first keeps the cards and says they are not updating", async ({
  page,
}) => {
  await mockRemoteDesktop(page)
  await page.goto("/remote-desktop")
  await expect(computerRows(page)).toHaveCount(4)
  await page.route("**/api/v1/remote-desktop/", (route) =>
    route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "bad_gateway", message: "the backend is restarting" },
      }),
    }),
  )
  await page
    .locator("[data-slot=host-identity]")
    .getByRole("button", { name: "More actions" })
    .click()
  await page.getByRole("menuitem", { name: "Check every computer again" }).click()
  const head = page.getByRole("region", { name: "Computers" }).locator("[data-slot=panel-header]")
  await expect(head.locator("[data-slot=stale]")).toContainText("Not updating")
  await expect(computerRows(page)).toHaveCount(4)
})

test("a paired Mac's card menu opens it in Control by name", async ({ page }) => {
  await mockRemoteDesktop(page)
  await page.goto("/remote-desktop")
  await page.getByRole("button", { name: "Actions for studio-mac" }).click()
  await page.getByRole("menuitem", { name: "Open in Control" }).click()
  await expect(page).toHaveURL(new RegExp(`/remote-desktop/${MAC}\\?mode=control$`))
})

test.describe("saved passwords on a narrow touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 800 } })

  test("Forget and Keep are reachable without changing the password field", async ({ page }) => {
    const { calls } = await mockRemoteDesktop(page)
    await page.goto("/remote-desktop")
    await page.getByRole("button", { name: "Actions for gaming-pc" }).tap()
    await page.getByRole("menuitem", { name: "Edit" }).tap()
    const dialog = page.getByRole("dialog", { name: "Edit gaming-pc" })
    for (const name of ["Forget it", "Keep it"]) {
      const toggle = dialog.getByRole("button", { name })
      await toggle.scrollIntoViewIfNeeded()
      await expectPressBox(toggle)
      await toggle.tap()
    }
    await expect(dialog.getByRole("button", { name: "Forget it" })).toBeVisible()
    expect(calls.updated).toHaveLength(0)
  })
})

test("a saved password can be forgotten from Edit, and is kept unless asked", async ({ page }) => {
  const { calls } = await mockRemoteDesktop(page)
  await page.goto("/remote-desktop")
  await page.getByRole("button", { name: "Actions for gaming-pc" }).click()
  await page.getByRole("menuitem", { name: "Edit" }).click()
  const dialog = page.getByRole("dialog", { name: "Edit gaming-pc" })
  await dialog.getByRole("button", { name: "Forget it" }).click()
  await expect(dialog).toContainText("Forgotten on save")
  await dialog.getByRole("button", { name: "Save" }).click()
  await expect.poll(() => calls.updated.length).toBe(1)
  expect(calls.updated[0].body).toMatchObject({ password: "" })
  await expect(dialog).toBeHidden()

  await page.getByRole("button", { name: "Actions for gaming-pc" }).click()
  await page.getByRole("menuitem", { name: "Edit" }).click()
  await dialog.getByLabel("Name", { exact: true }).fill("")
  await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled()
  await dialog.getByLabel("Name", { exact: true }).fill("gaming-rig")
  await dialog.getByRole("button", { name: "Save" }).click()
  await expect.poll(() => calls.updated.length).toBe(2)
  // An untouched password field is left out, which keeps the saved one.
  expect(calls.updated[1].body).not.toHaveProperty("password")
})

test("Stream pairs with Sunshine, keeps the PIN over Control while it is typed, then frames the stream", async ({
  page,
}) => {
  const { calls, state } = await mockRemoteDesktop(page)
  let sessions = 0
  await page.routeWebSocket(
    /\/api\/v1\/remote-desktop\/computers\/[0-9a-f]+\/session/,
    (socket) => {
      sessions += 1
      socket.send(instruction("", "6b1e3b54-6f2c-4d55-a0a2-5c7cf1c4b8d9"))
    },
  )
  await page.goto(`/remote-desktop/${MAC}?mode=stream`)
  await expect(page.getByText("Pair with Sunshine on studio-mac")).toBeVisible()
  // Stream mode closes Control: no Guacamole session is opened under it.
  expect(sessions).toBe(0)

  await page.getByRole("button", { name: "Pair", exact: true }).click()
  await expect(page.getByLabel("PIN 4 8 2 1")).toBeVisible()
  expect(calls.pairs).toEqual([MAC])
  await expect(page.getByText("Type this PIN into Sunshine on studio-mac")).toBeVisible()

  await page.getByRole("button", { name: "Type it through Control" }).click()
  await expect(page).not.toHaveURL(/mode=stream/)
  await expect.poll(() => sessions).toBe(1)
  const card = page.getByRole("status").filter({ hasText: "Sunshine PIN" })
  await expect(card.getByLabel("PIN 4 8 2 1")).toBeVisible()

  // Sunshine takes the PIN: the card goes on its own, and Stream frames the bridge's page.
  state.stream = streamView(PAIRED)
  await expect(card).toBeHidden({ timeout: 15_000 })
  await page
    .getByRole("radiogroup", { name: "How the screen is drawn" })
    .getByRole("radio", { name: /Stream/ })
    .click()
  const frame = page.locator('iframe[data-slot="remote-stream"]')
  await expect(frame).toHaveAttribute(
    "src",
    "/api/v1/remote-desktop/bridge/stream.html?hostId=41&appId=3",
  )
  await expect(
    page.frameLocator('iframe[data-slot="remote-stream"]').getByText("The bridge's stream page"),
  ).toBeVisible()
  const settings = async () =>
    page.evaluate(() => JSON.parse(localStorage.getItem("mlSettings") ?? "{}"))
  expect(await settings()).toMatchObject({
    dataTransport: "websocket",
    videoCodec: "h264",
    videoSize: "1080p",
    fps: 60,
    bitrate: 20000,
    videoFrameQueueSize: 3,
  })

  await page.getByRole("radio", { name: "Sharp" }).click()
  await expect.poll(async () => (await settings()).videoSize).toBe("1440p")
  expect((await settings()).bitrate).toBe(40000)
})

test("a paired Mac opens in Stream unless the address asks for Control, which says why", async ({
  page,
}) => {
  await mockRemoteDesktop(page, { stream: streamView(PAIRED) })
  await page.goto(`/remote-desktop/${MAC}`)
  await expect(page).toHaveURL(/mode=stream/)
  await expect(page.locator('iframe[data-slot="remote-stream"]')).toBeVisible()

  // Asked for Control, a Mac gets it, with the reason Stream is the default
  // and one press back to it.
  await page.goto(`/remote-desktop/${MAC}?mode=control`)
  await expect(page).not.toHaveURL(/mode=stream/)
  const note = page.locator('[data-slot="mac-control-note"]')
  await expect(note).toContainText("Screen Sharing is slow")
  await note.getByRole("button", { name: "Switch to Stream" }).click()
  await expect(page).toHaveURL(/mode=stream/)

  // A PC opens in Control, whatever Sunshine is paired with.
  await page.goto(`/remote-desktop/${OFFICE}`)
  await expect(page).not.toHaveURL(/mode=stream/)
  await expect(page.locator('[data-slot="mac-control-note"]')).toHaveCount(0)
})

test("Stream installs its bridge as a job on a server that has none", async ({ page }) => {
  const { calls } = await mockRemoteDesktop(page, {
    stream: streamView({ bridge: { ...BRIDGE, state: "missing", address: undefined } }),
  })
  await page.goto(`/remote-desktop/${OFFICE}?mode=stream`)
  await page.getByRole("button", { name: "Install Stream mode" }).click()
  await expect(page.getByText("Pair with Sunshine on office-pc")).toBeVisible()
  expect(calls.streamInstalls).toBe(1)
})

test("Stream says where Sunshine is turned on, in the computer's own system's words", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockRemoteDesktop(page, {
    stream: streamView({ sunshine: { state: "closed", error: "refused", checkedAt: 0 } }),
  })
  await page.goto(`/remote-desktop/${MAC}?mode=stream`)
  await expect(page.getByText("Turn on Sunshine on studio-mac")).toBeVisible()
  await expect(page.getByText("100.101.12.40:47989 (refused)", { exact: false })).toBeVisible()
  await expect(page.getByText("brew install lizardbyte/homebrew/sunshine")).toBeVisible()
  const control = page.getByRole("button", { name: "Do it through Control" })
  await expect(control).toBeInViewport({ ratio: 1 })
  await control.click()
  await expect(page).not.toHaveURL(/mode=stream/)
})

test("a Sunshine that takes the connection and answers nothing is called stuck, with how to free it", async ({
  page,
}) => {
  await mockRemoteDesktop(page, {
    stream: streamView({ sunshine: { state: "closed", error: "stuck", checkedAt: 0 } }),
  })
  await page.goto(`/remote-desktop/${MAC}?mode=stream`)
  await expect(page.getByText("Sunshine on studio-mac is stuck")).toBeVisible()
  await expect(page.getByText("Sunshine stuck")).toBeVisible()
  await expect(page.getByText("brew services restart sunshine")).toBeVisible()
  await expect(page.getByText("Look for a prompt on the computer's screen")).toBeVisible()
  await expect(page.getByRole("button", { name: "Pair", exact: true })).toHaveCount(0)
})

test("a session stays connected while another page is up, and only Disconnect ends it", async ({
  page,
}) => {
  await mockRemoteDesktop(page)
  const keys: string[] = []
  let opened = 0
  let closed = 0
  await page.routeWebSocket(
    /\/api\/v1\/remote-desktop\/computers\/[0-9a-f]+\/session/,
    (socket) => {
      opened += 1
      socket.onClose(() => (closed += 1))
      socket.onMessage((message) => {
        if (typeof message === "string" && message.startsWith("3.key,")) keys.push(message)
      })
      socket.send(instruction("", "6b1e3b54-6f2c-4d55-a0a2-5c7cf1c4b8d9"))
      socket.send(
        instruction("size", "0", "1280", "720") +
          instruction("rect", "0", "0", "0", "1280", "720") +
          instruction("sync", "1"),
      )
    },
  )
  await page.goto(`/remote-desktop/${OFFICE}`)
  const screen = page.getByRole("application", { name: "The screen of office-pc" })
  await expect(screen).toBeVisible()

  await page
    .getByRole("navigation", { name: "Computers" })
    .getByRole("link", { name: "Computers" })
    .click()
  await expect(page).toHaveURL(/\/remote-desktop$/)
  const dock = page.getByRole("complementary", { name: "Remote sessions" })
  await expect(dock).toContainText("office-pc")
  await expect(dock.getByRole("link")).toHaveCount(1)
  await expect(dock.getByRole("link", { name: "Open office-pc" })).toHaveAccessibleDescription(
    /Remote Desktop · 43 ms/,
  )
  // The rail's Remote Desktop leads back into the session, not to the overview.
  await expect(page.getByRole("link", { name: "Remote Desktop", exact: true })).toHaveAttribute(
    "href",
    `/remote-desktop/${OFFICE}?mode=control`,
  )
  expect(closed).toBe(0)

  const resume = dock.getByRole("link", { name: "Open office-pc" })
  await resume.press("a")
  await resume.click()
  await expect(screen).toBeVisible()
  await expect(dock).toBeHidden()
  expect(opened).toBe(1)
  expect(closed).toBe(0)

  await page.getByRole("link", { name: "Disconnect" }).click()
  await expect(page).toHaveURL(/\/remote-desktop$/)
  await expect.poll(() => closed).toBe(1)
  expect(keys).toEqual([])
  await expect(page.getByRole("complementary", { name: "Remote sessions" })).toHaveCount(0)
})

test("a session outlives a dock whose code cannot be had, and the reader has a way back", async ({
  page,
}) => {
  await mockRemoteDesktop(page)
  const code = await forgetCode(page, "held-sessions-dock")
  let opened = 0
  let closed = 0
  await page.routeWebSocket(
    /\/api\/v1\/remote-desktop\/computers\/[0-9a-f]+\/session/,
    (socket) => {
      opened += 1
      socket.onClose(() => (closed += 1))
      socket.send(instruction("", "6b1e3b54-6f2c-4d55-a0a2-5c7cf1c4b8d9"))
      socket.send(
        instruction("size", "0", "1280", "720") +
          instruction("rect", "0", "0", "0", "1280", "720") +
          instruction("sync", "1"),
      )
    },
  )
  await page.goto(`/remote-desktop/${OFFICE}`)
  const screen = page.getByRole("application", { name: "The screen of office-pc" })
  await expect(screen).toBeVisible()
  await expect.poll(code.asked).toBeGreaterThan(0)
  await expect(screen).toBeVisible()

  const computers = page
    .getByRole("navigation", { name: "Computers" })
    .getByRole("link", { name: "Computers" })
  await computers.click()
  await expect(page).toHaveURL(/\/remote-desktop$/)
  // The page and the rail stand, and a plain line stands where the dock would.
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeVisible()
  const corner = page.getByRole("complementary", { name: "Remote sessions" })
  await expect(corner).toContainText("A remote session is still connected")
  await corner.getByRole("link", { name: "Open office-pc" }).click()
  await expect(screen).toBeVisible()
  await expect(corner).toHaveCount(0)

  await computers.click()
  await code.givenUp()
  const before = code.asked()
  await corner.getByRole("button", { name: "Try again" }).click()
  await expect.poll(code.asked).toBeGreaterThan(before)
  await code.givenUp()
  await expect(corner).toContainText("could not be loaded")

  // The file is there again: the same press brings the dock itself.
  code.back()
  await corner.getByRole("button", { name: "Try again" }).click()
  await expect(corner.getByRole("button", { name: "Disconnect office-pc" })).toBeVisible()
  await expect(corner).not.toContainText("could not be loaded")
  expect(opened).toBe(1)
  expect(closed).toBe(0)
})

test("a computer opened while the session's code cannot be had leaves the page standing", async ({
  page,
}) => {
  await mockRemoteDesktop(page)
  const code = await forgetCode(page, "This computer is not in Remote Desktop")
  const session = await mockSession(page)
  await page.goto(`/remote-desktop/${OFFICE}`)
  const said = page.getByRole("alert").filter({ hasText: "The remote session could not be loaded" })
  await expect(said).toBeVisible()
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeVisible()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Remote Desktop")

  await code.givenUp()
  const before = code.asked()
  await said.getByRole("button", { name: "Try again" }).click()
  await expect.poll(code.asked).toBeGreaterThan(before)
  await code.givenUp()
  await expect(said).toBeVisible()

  // Left, it is over: no panel calls it connected, the rail leads to the
  // computers again, and it does not connect by itself once the code is back.
  await said.getByRole("link", { name: "Back to the computers" }).click()
  await expect(page).toHaveURL(/\/remote-desktop$/)
  await expect(page.getByRole("link", { name: "Remote Desktop", exact: true })).toHaveAttribute(
    "href",
    "/remote-desktop",
  )
  await code.givenUp()
  code.back()
  const rows = page.getByRole("link", { name: "Connect to office-pc" })
  await page.getByRole("link", { name: "Add a computer" }).first().click()
  await expect(page).toHaveURL(/\/remote-desktop\/new$/)
  // Fixed wait for a non-event: the code is here by now, and nothing connects.
  await page.waitForTimeout(600)
  await expect(page.getByRole("complementary", { name: "Remote sessions" })).toHaveCount(0)
  expect(session.opened).toBe(0)

  await page.goBack()
  await rows.first().click()
  await expect(page.getByRole("application", { name: "The screen of office-pc" })).toBeVisible()
  expect(session.opened).toBe(1)
})

test("a session whose Guacamole cannot be loaded says so, and Try again connects it", async ({
  page,
}) => {
  await mockRemoteDesktop(page)
  // What only Guacamole's own file says: the session's page is drawn without it.
  const code = await forgetCode(page, "audio/L8")
  const session = await mockSession(page)
  await page.goto(`/remote-desktop/${OFFICE}`)
  const pane = page.locator("[data-slot=remote-screen-pane]")
  await expect(pane).toContainText("The remote session could not be loaded")
  await expect(pane).toContainText("Nothing was sent to office-pc")
  await expect(pane).toContainText("not connected")
  await expect(page.getByText(/connecting/i)).toHaveCount(0)

  await code.givenUp()
  const before = code.asked()
  await pane.getByRole("button", { name: "Try again" }).click()
  await expect.poll(code.asked).toBeGreaterThan(before)
  await code.givenUp()
  await expect(pane).toContainText("The remote session could not be loaded")

  // It was never connected, so it is over when its page is left.
  await pane.getByRole("link", { name: "Back to the computers" }).last().click()
  await expect(page).toHaveURL(/\/remote-desktop$/)
  await expect(page.getByRole("link", { name: "Remote Desktop", exact: true })).toHaveAttribute(
    "href",
    "/remote-desktop",
  )
  await expect(page.getByRole("complementary", { name: "Remote sessions" })).toHaveCount(0)

  await page.getByRole("link", { name: "Connect to office-pc" }).first().click()
  await expect(pane).toContainText("The remote session could not be loaded")
  await code.givenUp()
  expect(session.opened).toBe(0)
  code.back()
  await pane.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByRole("application", { name: "The screen of office-pc" })).toBeVisible()
  await expect(pane).not.toContainText("could not be loaded")
  expect(session.opened).toBe(1)
})

test("a stream keeps playing while another page is up, with only the computer's own pointer", async ({
  page,
}) => {
  await mockRemoteDesktop(page, { stream: streamView(PAIRED) })
  let loads = 0
  page.on("request", (request) => {
    if (request.url().includes("/bridge/stream.html")) loads += 1
  })
  await page.goto(`/remote-desktop/${MAC}?mode=stream`)
  const frame = page.locator('iframe[data-slot="remote-stream"]')
  await expect(frame).toBeVisible()
  const hidden = () =>
    frame.evaluate((node) =>
      Boolean((node as HTMLIFrameElement).contentDocument?.getElementById("jd-hide-pointer")),
    )
  await expect.poll(hidden).toBe(true)
  await page.getByRole("switch", { name: "Show this computer's pointer too" }).click()
  await expect.poll(hidden).toBe(false)
  await page
    .frameLocator('iframe[data-slot="remote-stream"]')
    .locator("body")
    .evaluate((body) => {
      const video = body.ownerDocument.createElement("video")
      Object.defineProperties(video, {
        paused: { value: false },
        ended: { value: false },
        readyState: { value: 3 },
        videoWidth: { value: 1920 },
      })
      body.append(video)
      video.dispatchEvent(new Event("playing"))
    })
  await expect(page.getByText("streaming", { exact: true })).toBeVisible()

  await page
    .getByRole("navigation", { name: "Computers" })
    .getByRole("link", { name: "Computers" })
    .click()
  const dock = page.getByRole("complementary", { name: "Remote sessions" })
  await expect(dock).toContainText("Streaming")
  await dock.getByRole("link", { name: "Open studio-mac" }).click()
  await expect(frame).toBeVisible()
  await expect(page).toHaveURL(/mode=stream/)
  expect(loads).toBe(1)
})

test("the session's column switches how the screen is drawn, and the computers can be put away", async ({
  page,
}) => {
  await mockRemoteDesktop(page, { stream: streamView(PAIRED) })
  await page.routeWebSocket(
    /\/api\/v1\/remote-desktop\/computers\/[0-9a-f]+\/session/,
    (socket) => {
      socket.send(instruction("", "6b1e3b54-6f2c-4d55-a0a2-5c7cf1c4b8d9"))
    },
  )
  await page.goto(`/remote-desktop/${MAC}?mode=control`)
  const panel = page.getByRole("complementary", { name: "Session" })
  const modes = panel.getByRole("radiogroup", { name: "How the screen is drawn" })
  await expect(panel).toContainText("guacd on this server connects over")
  await expect(modes.locator('[role="radio"][tabindex="0"]')).toHaveCount(1)
  await expect(modes.getByRole("radio", { name: /Screen Sharing/ })).toHaveAttribute(
    "aria-checked",
    "true",
  )
  // The top bar names the computer and how it is drawn, with no switch in it.
  await expect(page.locator("[data-slot=pane-header]").getByRole("radio")).toHaveCount(0)

  await modes.getByRole("radio", { name: /Screen Sharing/ }).press("ArrowRight")
  await expect(page).toHaveURL(/mode=stream/)
  await expect(page.locator('iframe[data-slot="remote-stream"]')).toBeVisible()
  await expect(panel.getByRole("radio", { name: "Smooth" })).toHaveAttribute("aria-checked", "true")
  await expect(panel).toContainText("Paired with Sunshine")
  await expect(panel).toContainText("Moonlight on this server reaches Sunshine")
  const quality = panel.getByRole("radiogroup", { name: "Stream quality" })
  await expectNamedByItsWords(quality.getByRole("radio"))
  await quality.getByRole("radio", { name: "Smooth" }).press("End")
  await expect(quality.getByRole("radio", { name: "Max" })).toBeChecked()
  await expect(quality.locator('[role="radio"][tabindex="0"]')).toHaveCount(1)

  const computers = page.getByRole("navigation", { name: "Computers" })
  await expect(computers).toBeVisible()
  await page.getByRole("button", { name: "Hide the computers" }).click()
  await expect(computers).toBeHidden()
  await page.getByRole("button", { name: "Show the computers" }).click()
  await expect(computers).toBeVisible()
})

test("the session's column states the round trip as a dot and a figure", async ({ page }) => {
  await mockRemoteDesktop(page)
  await mockSession(page)
  await page.goto(`/remote-desktop/${OFFICE}`)
  const state = page.getByRole("complementary", { name: "Session" }).locator("[data-slot=status]")
  await expect(state).toHaveText("43 ms")
  await expect(state.locator("[data-slot=status-dot]")).toHaveCount(1)
  expect(await colouredPills(page)).toEqual([])
})

test("each choice in the session's column is named by what it shows", async ({ page }) => {
  await mockRemoteDesktop(page)
  await mockSession(page)
  await page.goto(`/remote-desktop/${OFFICE}`)
  const panel = page.getByRole("complementary", { name: "Session" })
  const density = panel.getByRole("radiogroup", { name: "Picture density" })
  await expect(density.getByRole("radio")).toHaveCount(2)
  await expectNamedByItsWords(density.getByRole("radio"))
  await expectNamedByItsWords(
    panel.getByRole("radiogroup", { name: "How the screen is drawn" }).getByRole("radio"),
  )
})

test("a browser on the tailnet is sent the stream over WebRTC, at up to Max", async ({ page }) => {
  await mockRemoteDesktop(page, {
    stream: streamView({
      ...PAIRED,
      transport: "webrtc",
      bridge: { ...BRIDGE, media: "100.110.34.31:40000-40019" },
    }),
  })
  await page.goto(`/remote-desktop/${MAC}?mode=stream`)
  await expect(page.locator('iframe[data-slot="remote-stream"]')).toBeVisible()
  const panel = page.getByRole("complementary", { name: "Session" })
  // What carries the picture is a fact of the route, and no more coloured than its codec.
  await expect(panel.getByText("H.264 · WebRTC", { exact: true })).toBeVisible()
  await expect(panel.locator(".bg-wash-success")).toHaveCount(0)
  const settings = async () =>
    page.evaluate(() => JSON.parse(localStorage.getItem("mlSettings") ?? "{}"))
  await expect.poll(async () => (await settings()).dataTransport).toBe("auto")

  await panel.getByRole("radio", { name: "Max" }).click()
  await expect.poll(async () => (await settings()).fps).toBe(120)
  expect(await settings()).toMatchObject({
    videoSize: "1440p",
    bitrate: 80000,
    videoFrameQueueSize: 3,
  })
})

/**
 * Sunshine's part, played by the bridge's page: a 16:10 screen fitted into
 * the 16:9 size the stream asks for, padded black, drawn the way the bridge
 * draws its picture — fixed in the middle of its page, capped at the page and
 * contained.
 */
const SIXTEEN_TEN_BRIDGE = `<!doctype html><title>Stream</title>
<style>
  html, body { margin: 0; height: 100%; background: #000; }
  .video-stream {
    position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%);
    max-width: 100vw; max-height: 100vh; min-width: 100vmin; min-height: 100vmin;
  }
  canvas.video-stream { width: 100%; height: 100%; object-fit: contain; }
</style>
<div id="input" tabindex="0"></div><div id="root"></div>
<script>
  const settings = JSON.parse(localStorage.getItem("mlSettings") || "{}")
  const height = { "720p": 720, "1080p": 1080, "1440p": 1440 }[settings.videoSize]
  const width = (height * 16) / 9
  const canvas = document.createElement("canvas")
  canvas.className = "video-stream"
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d")
  context.fillStyle = "#000"
  context.fillRect(0, 0, width, height)
  context.fillStyle = "#3a6ea5"
  context.fillRect((width - height * 1.6) / 2, 0, height * 1.6, height)
  document.getElementById("root").append(canvas)
</script>`

test("a stream takes the whole content area in the computer's own shape, its padding cut off, without loading again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await mockRemoteDesktop(page, { stream: streamView(PAIRED) })
  let loads = 0
  await page.route("**/api/v1/remote-desktop/bridge/**", (route) => {
    loads += 1
    return route.fulfill({ status: 200, contentType: "text/html", body: SIXTEEN_TEN_BRIDGE })
  })
  await page.goto(`/remote-desktop/${MAC}?mode=stream`)
  await page.getByRole("button", { name: "Hide the computers" }).click()
  await page.getByRole("button", { name: "Hide the session tools" }).click()

  // The session is the shell's content area, edge to edge: no measure, no gutter.
  const workspace = await page.locator("[data-slot=remote-workspace]").boundingBox()
  const area = await page.locator("[data-workspace-shell-scroll]").boundingBox()
  expect(workspace).toEqual(area)

  // The frame takes the Mac's 16:10 once it is read off the padding, as large
  // as the space under the strip.
  const frame = page.locator('iframe[data-slot="remote-stream"]')
  const ground = frame.locator("xpath=..")
  const frameShape = async () => {
    const box = await frame.boundingBox()
    return box ? Math.round((box.width / box.height) * 100) / 100 : 0
  }
  await expect.poll(frameShape, { timeout: 10_000 }).toBe(1.6)
  await expect(page.getByText("Waiting for a picture…")).toHaveCount(0)
  await expect(page.getByText("streaming", { exact: true })).toHaveCount(0)
  const [frameBox, groundBox] = [await frame.boundingBox(), await ground.boundingBox()]
  expect(
    Math.min(
      Math.abs(frameBox!.width - groundBox!.width),
      Math.abs(frameBox!.height - groundBox!.height),
    ),
  ).toBeLessThanOrEqual(1)

  // The 16:9 picture is drawn past the frame's sides by its padding, so the
  // screen's edges meet the frame's: the bridge maps the pointer over the
  // whole picture, and it lands on the screen where it is drawn.
  const picture = () =>
    page
      .frameLocator('iframe[data-slot="remote-stream"]')
      .locator(".video-stream")
      .evaluate((canvas) => {
        const rect = canvas.getBoundingClientRect()
        const padding = (rect.width - rect.height * 1.6) / 2
        // The frame's width need not be a whole number of pixels, so an edge
        // can sit a fraction to either side: `+ 0` reads a rounded -0 as the
        // 0 it is.
        const whole = (value: number) => Math.round(value) + 0
        return {
          shape: Math.round((rect.width / rect.height) * 100) / 100,
          height: whole(rect.height - innerHeight),
          left: whole(rect.left + padding),
          right: whole(rect.right - padding - innerWidth),
        }
      })
  await expect.poll(picture).toEqual({ shape: 1.78, height: 0, left: 0, right: 0 })

  // A new shape redraws the picture and leaves the stream alone: it is still
  // the one 16:9 session, at the quality's size.
  // Fixed wait for a non-event: a new shape does not load the stream again.
  await page.waitForTimeout(2000)
  expect(loads).toBe(1)
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("mlSettings") ?? "{}").videoSize),
  ).toBe("1080p")

  // The computer's shape is remembered: the next session is framed at once.
  await page.reload()
  await expect(frame).toBeVisible()
  await expect.poll(frameShape, { timeout: 1500 }).toBe(1.6)
  await expect
    .poll(picture, { timeout: 1500 })
    .toEqual({ shape: 1.78, height: 0, left: 0, right: 0 })
  expect(loads).toBe(2)
})

test.describe("switching computers by touch", () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } })

  test("the dock folds to one control in landscape and keeps every session reachable", async ({
    page,
  }) => {
    await mockRemoteDesktop(page, { stream: streamView(PAIRED) })
    await page.routeWebSocket(
      /\/api\/v1\/remote-desktop\/computers\/[0-9a-f]+\/session/,
      (socket) => {
        socket.send(instruction("", "6b1e3b54-6f2c-4d55-a0a2-5c7cf1c4b8d9"))
        socket.send(instruction("size", "0", "1280", "720") + instruction("sync", "1"))
      },
    )
    await page.goto(`/remote-desktop/${MAC}?mode=stream`)
    const rail = page.getByRole("navigation", { name: "Computers" })
    await rail.getByRole("link", { name: /^office-pc/ }).tap()
    await expect(page.getByRole("application", { name: "The screen of office-pc" })).toBeVisible()
    await rail.getByRole("link", { name: "Computers", exact: true }).tap()
    const dock = page.getByRole("complementary", { name: "Remote sessions" })
    await expect(dock.getByRole("link")).toHaveCount(2)
    await page.setViewportSize({ width: 568, height: 320 })
    const sessions = page.getByRole("button", { name: "Remote sessions" })
    await expectPressBox(sessions)
    await expect(tabBar(page)).toBeInViewport()
    await expectGlassBudget(page, "the folded sessions above the phone tabs")
    await sessions.tap()
    await expect(dock.getByRole("link")).toHaveCount(2)
    for (const name of ["studio-mac", "office-pc"]) {
      const open = dock.getByRole("link", { name: `Open ${name}` })
      await open.scrollIntoViewIfNeeded()
      await expectPressBox(open)
      await expectPressBox(dock.getByRole("button", { name: `Disconnect ${name}` }))
    }
    const disconnect = dock.getByRole("button", { name: "Disconnect studio-mac" })
    await disconnect.press("Enter")
    const remaining = dock.getByRole("link", { name: "Open office-pc" })
    await expect(remaining).toBeFocused()
    await expect(dock.getByRole("link")).toHaveCount(1)
    await page.keyboard.press("Escape")
    await expect(sessions).toBeFocused()
    await page.setViewportSize({ width: 320, height: 640 })
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"))
    await expect(sessions).toBeHidden()
    await expectPressBox(remaining)
    await expectPressBox(dock.getByRole("button", { name: "Disconnect office-pc" }))
    await expect(remaining.getByText("office-pc", { exact: true })).toBeVisible()
    await expect.poll(() => dock.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await remaining.tap()
    await expect(page.getByRole("application", { name: "The screen of office-pc" })).toBeVisible()
  })

  test("each computer in the session rail has its own press target", async ({ page }) => {
    await mockRemoteDesktop(page, { stream: streamView(PAIRED) })
    await page.goto(`/remote-desktop/${MAC}?mode=stream`)
    const list = page.getByRole("navigation", { name: "Computers" })
    await expectPressBox(list.getByRole("link", { name: "Computers", exact: true }))
    await expectPressBox(list.getByRole("link", { name: "Add a computer" }))
    await expectPressBox(list.getByRole("link", { name: /^office-pc/ }))
    await expectPressBox(list.getByRole("link", { name: /^gaming-pc/ }))
  })
})

// Between a phone and a wide screen the computers are a rail and the tools a
// sheet: both beside the screen would leave it a strip.
test("session tools remain accessible at 1024px", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await mockRemoteDesktop(page, { stream: streamView(PAIRED) })
  await page.goto(`/remote-desktop/${MAC}?mode=stream`)
  await expect(page.locator("[data-slot=pane-bar]")).toBeHidden()
  await page.getByRole("button", { name: "Show the session tools" }).click()
  const tools = page.getByRole("dialog", { name: "Session tools" })
  await expect(tools.getByRole("radiogroup", { name: "How the screen is drawn" })).toBeVisible()
  await expect(tools.getByRole("radiogroup", { name: "Stream quality" })).toBeVisible()
  await expect(
    tools.getByRole("switch", { name: "Show this computer's pointer too" }),
  ).toBeVisible()
  await tools.getByRole("radio", { name: /Screen Sharing/ }).click()
  await page.getByRole("button", { name: "Show the session tools" }).click()
  await expect(tools.getByLabel("Text to paste on studio-mac")).toBeVisible()
  await tools.getByRole("button", { name: "Close", exact: true }).click()
  const trigger = page.getByRole("button", { name: "Show the session tools" })
  await expect(trigger).toBeFocused()
  await trigger.press("Enter")
  await expect(tools).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(trigger).toBeFocused()
})

test("on a phone a session is one pane at a time, and the screen keeps its connection behind the others", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockRemoteDesktop(page, { stream: streamView(PAIRED) })
  let opened = 0
  let closed = 0
  const sizes: string[] = []
  await page.routeWebSocket(
    /\/api\/v1\/remote-desktop\/computers\/[0-9a-f]+\/session/,
    (socket) => {
      opened += 1
      socket.onClose(() => (closed += 1))
      socket.onMessage((message) => {
        if (typeof message === "string" && message.startsWith("4.size,")) sizes.push(message)
      })
      socket.send(instruction("", "6b1e3b54-6f2c-4d55-a0a2-5c7cf1c4b8d9"))
      socket.send(
        instruction("size", "0", "1280", "720") +
          instruction("rect", "0", "0", "0", "1280", "720") +
          instruction("sync", "1"),
      )
    },
  )
  await page.goto(`/remote-desktop/${MAC}?mode=control`)
  const screen = page.getByRole("application", { name: "The screen of studio-mac" })
  await expect(screen).toBeVisible()

  // The session is the whole content area on a phone too, with the bar over the
  // screen and no product tabs under it.
  const workspace = await page.locator("[data-slot=remote-workspace]").boundingBox()
  const area = await page.locator("[data-workspace-shell-scroll]").boundingBox()
  expect(workspace).toEqual(area)
  const bar = page.getByRole("navigation", { name: "Remote session" })
  await expect(bar.getByRole("button")).toHaveText(["Screen", "Tools", "Computers"])
  await expect(bar.getByRole("button", { name: "Screen" })).toHaveAttribute("aria-current", "page")
  await expect(page.locator("[data-slot=tab-bar]")).toHaveCount(0)
  await expectPane(bar, page.locator("[data-slot=remote-screen-pane]"))
  // No sheet and no button for one: the bar has the stop.
  await expect(page.getByRole("button", { name: /the session tools$/ })).toBeHidden()
  // The strip is one row over the bar, so the name comes first, and it is whole in it.
  const strip = page.locator("[data-slot=remote-workspace] [data-slot=pane-header]")
  const stripBox = (await strip.boundingBox())!
  expect(stripBox.height).toBeLessThanOrEqual(44)
  expect(stripBox.y + stripBox.height).toBeLessThanOrEqual((await bar.boundingBox())!.y)
  const name = strip.getByText("studio-mac", { exact: true })
  await expect(name).toBeVisible()
  expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  await expect(strip.getByRole("link", { name: "Disconnect" })).toBeVisible()

  await expect.poll(() => sizes.length).toBeGreaterThan(0)
  // The frame's own first measure may say the size once more.
  // Fixed wait for a non-event: the frame's own first measure has said its size, if it says one
  // more.
  await page.waitForTimeout(600)
  const said = sizes.length
  await bar.getByRole("button", { name: "Tools" }).click()
  const tools = page.getByRole("complementary", { name: "Session" })
  await expect(tools.getByRole("radiogroup", { name: "How the screen is drawn" })).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(screen).toBeHidden()
  // Text typed for the computer's clipboard waits there across a look at the others.
  await tools.getByLabel("Text to paste on studio-mac").fill("from the phone")

  await bar.getByRole("button", { name: "Computers" }).click()
  const computers = page.getByRole("navigation", { name: "Computers" })
  await expect(computers.getByRole("link", { name: /office-pc/ })).toHaveAttribute(
    "href",
    `/remote-desktop/${OFFICE}`,
  )
  await expect(computers.getByRole("link", { name: /studio-mac/ })).toHaveAttribute(
    "aria-current",
    "page",
  )
  await expect(tools).toBeHidden()

  await bar.getByRole("button", { name: "Tools" }).click()
  await expect(tools.getByLabel("Text to paste on studio-mac")).toHaveValue("from the phone")
  // A screen that is not drawn has no size to send, and its tunnel stays up.
  // Fixed wait for a non-event: a screen that is not drawn sends no size.
  await page.waitForTimeout(600)
  expect(sizes).toHaveLength(said)
  expect(opened).toBe(1)
  expect(closed).toBe(0)

  // Picking the other way to draw the screen goes back to look at it.
  await tools.getByRole("radio", { name: /Stream/ }).click()
  await expect(bar.getByRole("button", { name: "Screen" })).toHaveAttribute("aria-current", "page")
  await expect(page.locator('iframe[data-slot="remote-stream"]')).toBeVisible()
  // A stream's state is a longer word, under the name rather than beside it.
  await expect(strip.getByText("ready to stream")).toBeVisible()
  expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  expect((await strip.boundingBox())!.height).toBeLessThanOrEqual(44)
  await bar.getByRole("button", { name: "Tools" }).click()
  await expect(tools.getByRole("radiogroup", { name: "Stream quality" })).toBeVisible()
  await expect(
    tools.getByRole("switch", { name: "Show this computer's pointer too" }),
  ).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  await bar.getByRole("button", { name: "Screen" }).click()
  await page.setViewportSize({ width: 320, height: 770 })
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"))
  await expect(strip.getByRole("link", { name: "Disconnect" })).toBeInViewport({ ratio: 1 })
  await expect(name).toBeVisible()
  expect(await name.evaluate((node) => node.clientWidth)).toBeGreaterThan(100)
  expect(await strip.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  await strip.getByRole("link", { name: "Back to the computers" }).click()
  await expect(page).toHaveURL(/\/remote-desktop$/)
  await expect(tabBar(page)).toBeInViewport()
  await expect(page.locator("[data-slot=held-session]")).toBeHidden()
  const dock = page.getByRole("complementary", { name: "Remote sessions" })
  await expect(dock).toBeInViewport()
  await expect(dock).toHaveCSS("opacity", "1")
  await expectGlassBudget(page, "the held session above the phone tabs")
})

test("large type keeps the session and tools controls separate before and after connection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockRemoteDesktop(page)
  let connect: () => void
  await page.routeWebSocket(/\/api\/v1\/remote-desktop\/computers\/[^/]+\/session/, (socket) => {
    connect = () => {
      socket.send(instruction("", "6b1e3b54-6f2c-4d55-a0a2-5c7cf1c4b8d9"))
      socket.send(instruction("size", "0", "1280", "720") + instruction("sync", "1"))
    }
  })
  await page.goto(`/remote-desktop/${OFFICE}`)
  await expect(page.getByText("Connecting to office-pc…")).toBeVisible()
  await expect(page.getByRole("complementary", { name: "Session" })).not.toContainText("idle")
  await page.addStyleTag({ content: "html{font-size:200% !important}" })
  const strip = page.locator("[data-slot=remote-screen-pane] [data-slot=pane-header]")
  const toggle = strip.getByRole("button", { name: "Show the session tools" })
  const disconnect = strip.getByRole("link", { name: "Disconnect" })
  for (const width of [1440, 1200]) {
    await page.setViewportSize({ width, height: 900 })
    // With the shell rail folded only the wider desk still has 40rem to
    // keep Computers beside the session. Both use a sheet for the tools.
    await expect(page.getByRole("navigation", { name: "Computers" })).toBeVisible({
      visible: width === 1440,
    })
    await expect(strip.getByText("office-pc", { exact: true })).toBeVisible()
    for (const control of [
      toggle,
      strip.getByRole("button", { name: /^Fullscreen/ }),
      disconnect,
    ]) {
      await expectPressBox(control, 24)
      await control.focus()
      await expect(control).toBeFocused()
    }
    await toggle.click()
    const sheet = page.getByRole("dialog", { name: "Session tools" })
    await expect(sheet.getByText("office-pc", { exact: true })).toBeInViewport()
    await expectPressBox(sheet.getByRole("link", { name: "Disconnect" }), 24)
    await page.keyboard.press("Escape")
    await expect(toggle).toBeFocused()
    if (width === 1440) {
      await expect.poll(() => typeof connect).toBe("function")
      connect!()
      await expect(page.getByRole("application", { name: "The screen of office-pc" })).toBeVisible()
    }
  }
  await disconnect.click()
  await expect(page).toHaveURL(/\/remote-desktop$/)
})

test("the session's strip stays one row with both columns open at 1280px", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await mockRemoteDesktop(page)
  await page.routeWebSocket(
    /\/api\/v1\/remote-desktop\/computers\/[0-9a-f]+\/session/,
    (socket) => {
      socket.send(instruction("", "6b1e3b54-6f2c-4d55-a0a2-5c7cf1c4b8d9"))
      socket.send(
        instruction("size", "0", "1280", "720") +
          instruction("rect", "0", "0", "0", "1280", "720") +
          instruction("sync", "1"),
      )
    },
  )
  await page.goto(`/remote-desktop/${OFFICE}`)
  await expect(page.getByRole("application", { name: "The screen of office-pc" })).toBeVisible()
  await expect(page.getByRole("navigation", { name: "Computers" })).toBeVisible()
  const tools = page.getByRole("complementary", { name: "Session" })
  await expect(tools).toBeVisible()
  const strip = page.locator("[data-slot=remote-screen-pane] [data-slot=pane-header]")
  await expect(strip.getByRole("button", { name: "Keys" })).toBeVisible()
  // It folded Disconnect and fullscreen under the rest at this width.
  expect((await strip.boundingBox())!.height).toBeLessThanOrEqual(44)
  await expect(page.locator("[data-slot=pane-bar]")).toBeHidden()

  // The tunnel reports once a second. Each reading needs a whole row in the narrow pane.
  const readout = tools.locator("[data-slot=session-readout]")
  await expect(readout.locator("dt")).toHaveText(["drawn a second", "sent a second", "to draw one"])
  await expect(readout.locator("dd")).toHaveText([/^\d+$/, /^\d+$/, /^\d+ ms$/])
  const tops = await readout
    .locator("dt, dd")
    .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().top))
  expect(new Set(tops).size).toBe(3)
  const clipped = await readout
    .locator("dt, dd")
    .evaluateAll((cells) =>
      cells.filter((cell) => cell.scrollWidth > cell.clientWidth).map((cell) => cell.textContent),
    )
  expect(clipped).toEqual([])
})

test("a computer that is not in Remote Desktop is said with the way back", async ({ page }) => {
  await mockRemoteDesktop(page)
  await page.goto("/remote-desktop/0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f")
  const state = page.locator("[data-slot=empty-state]")
  await expect(state).toContainText("This computer is not in Remote Desktop")
  await expect(state.getByRole("link", { name: "Back to the computers" })).toHaveAttribute(
    "href",
    "/remote-desktop",
  )
})

for (const path of ["/remote-desktop/new", `/remote-desktop/${MAC}?mode=control`]) {
  test(`inventory failures show their reason and retry on ${path}`, async ({ page }) => {
    await mockRemoteDesktop(page)
    let fail = true
    await page.route("**/api/v1/remote-desktop/", async (route) => {
      if (!fail) return route.fallback()
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "unavailable",
            message: "Computer inventory unavailable",
            retryable: false,
          },
        }),
      })
    })
    await page.goto(path)
    await expect(
      page.getByRole("alert").filter({ hasText: "Computer inventory unavailable" }),
    ).toContainText("Computer inventory unavailable")
    fail = false
    await page.getByRole("button", { name: "Try again" }).click()
    await expect(
      page.getByRole("alert").filter({ hasText: "Computer inventory unavailable" }),
    ).toHaveCount(0)
    if (path.endsWith("/new"))
      await expect(page.getByRole("button", { name: "Add workshop-pc" })).toBeVisible()
    else await expect(page.getByText("Connecting to studio-mac…")).toBeVisible()
  })
}

test("a paired Sunshine without applications is ready but has no live session", async ({
  page,
}) => {
  await mockRemoteDesktop(page, { stream: streamView({ ...PAIRED, apps: [] }) })
  await page.goto(`/remote-desktop/${MAC}?mode=stream`)
  await expect(page.getByText("ready to stream", { exact: true })).toBeVisible()
  await expect(page.getByText(/offers nothing to stream/)).toBeVisible()
  await expect(page.locator('iframe[data-slot="remote-stream"]')).toHaveCount(0)
  await expect(page.getByText("streaming", { exact: true })).toHaveCount(0)
})

test("a failed stream read offers one retry on the phone and still names the computer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockRemoteDesktop(page, { stream: streamView(PAIRED) })
  let fail = true
  await page.route(`**/api/v1/remote-desktop/computers/${MAC}/stream`, (route) =>
    fail
      ? route.fulfill({
          status: 503,
          json: { error: { code: "unavailable", message: "Stream unavailable", retryable: false } },
        })
      : route.fallback(),
  )
  await page.goto(`/remote-desktop/${MAC}?mode=stream`)
  await expect(page.getByText("Stream unavailable", { exact: true })).toBeVisible()
  const header = page.locator("[data-slot=remote-workspace] [data-slot=pane-header]")
  await expect(header.getByText("studio-mac", { exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Disconnect" })).toBeInViewport()
  const retry = page.getByRole("button", { name: "Try again" })
  await expect(retry).toBeInViewport()
  fail = false
  await retry.click()
  await expect(page.getByText("Waiting for a picture…")).toBeVisible()
  await expect(retry).toHaveCount(0)
})

test("a prepared stream without a picture offers Control after the wait", async ({ page }) => {
  await page.clock.install()
  await mockRemoteDesktop(page, { stream: streamView(PAIRED) })
  await page.goto(`/remote-desktop/${MAC}?mode=stream`)
  await expect(page.getByText("Waiting for a picture…")).toBeVisible()
  await page.clock.fastForward(31_000)
  await expect(page.getByText("No picture yet")).toBeVisible()
  await page.getByRole("button", { name: "Use Control" }).click()
  await expect(page).not.toHaveURL(/mode=stream/)
  await expect(page.getByRole("link", { name: "Disconnect" })).toBeVisible()
})

test("streaming status requires playback and returns to ready when video stalls", async ({
  page,
}) => {
  await mockRemoteDesktop(page, { stream: streamView(PAIRED) })
  await page.goto(`/remote-desktop/${MAC}?mode=stream`)
  const frame = page.frameLocator('iframe[data-slot="remote-stream"]')
  await expect(frame.getByText("The bridge's stream page")).toBeVisible()
  await expect(page.getByText("ready to stream", { exact: true })).toBeVisible()
  const waiting = page.getByText("Waiting for a picture…")
  await expect(waiting).toBeVisible()
  await frame.locator("body").evaluate((body) => {
    const video = body.ownerDocument.createElement("video")
    Object.defineProperties(video, {
      paused: { value: false },
      ended: { value: false },
      readyState: { value: 3 },
      videoWidth: { value: 1920 },
    })
    body.append(video)
    video.dispatchEvent(new Event("playing"))
  })
  await expect(page.getByText("streaming", { exact: true })).toBeVisible()
  await expect(waiting).toHaveCount(0)
  await frame.locator("video").evaluate((video) => video.dispatchEvent(new Event("waiting")))
  await expect(waiting).toBeVisible()
  await expect(page.getByText("ready to stream", { exact: true })).toBeVisible()
  await frame.locator("video").evaluate((video) => video.dispatchEvent(new Event("timeupdate")))
  await expect(page.getByText("ready to stream", { exact: true })).toBeVisible()
  await frame.locator("video").evaluate((video) => video.dispatchEvent(new Event("playing")))
  await expect(page.getByText("streaming", { exact: true })).toBeVisible()
  // A new inaccessible document supplies no playback proof from the former player.
  await page.locator('iframe[data-slot="remote-stream"]').evaluate((node) => {
    const iframe = node as HTMLIFrameElement
    iframe.setAttribute("sandbox", "")
    iframe.src += "&isolated=true"
  })
  await expect(page.getByText("ready to stream", { exact: true })).toBeVisible()
})

test("an empty computer list keeps one Add a computer action in the empty state", async ({
  page,
}) => {
  await mockRemoteDesktop(page, {
    overview: overview({ computers: [], sessions: [] }),
  })
  await page.goto("/remote-desktop")
  const identity = page.locator("[data-slot=host-identity]")
  const empty = page.locator("[data-slot=empty-state]")
  await expect(empty.getByText("No computers yet", { exact: true })).toBeVisible()
  await expect(identity.getByRole("link", { name: "Add a computer", exact: true })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Add a computer", exact: true })).toHaveCount(1)
  const add = empty.getByRole("link", { name: "Add a computer", exact: true })
  await expect(add).toBeVisible()
  await expect(add).toHaveAttribute("href", "/remote-desktop/new")
})
