import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { choosePageView } from "./page-views"
import { mockVMs, vmTarget } from "./vms-fixture"

test.use({ viewport: { width: 1440, height: 900 } })

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const menu = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true })
const screen = (page: Page) => page.locator('canvas[aria-label="Display of build"]')
const details = "/vms/libvirt/build"

const width = 64
const height = 40
const pixel = [47, 98, 155, 255]

// RFB 3.8, true-colour, no extensions. Exercise the installed noVNC client
// through its own WebSocket, canvas, keyboard and authentication handlers.
function serverInit() {
  const name = Buffer.from("Test display")
  const header = Buffer.alloc(24)
  header.writeUInt16BE(width, 0)
  header.writeUInt16BE(height, 2)
  header.set([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16], 4)
  header.writeUInt32BE(name.length, 20)
  return Buffer.concat([header, name])
}

function rawFrame() {
  const head = Buffer.alloc(16)
  head.writeUInt16BE(1, 2)
  head.writeUInt16BE(width, 8)
  head.writeUInt16BE(height, 10)
  return Buffer.concat([head, Buffer.alloc(width * height * 4, Buffer.from(pixel))])
}

type Auth = "none" | "password" | "unsupported"

function simulateDisplay(socket: WebSocketRoute, auth: Auth) {
  const peer = {
    socket,
    closed: false,
    replies: 0,
    text: false,
    shared: false,
    pixels: false,
    keys: [] as [number, number][],
    buttons: [] as number[],
    clipboard: false,
  }
  let stage: "version" | "security" | "password" | "init" | "connected" = "version"
  socket.onClose(() => {
    peer.closed = true
  })
  socket.onMessage((data) => {
    if (typeof data === "string") {
      peer.text = true
      return
    }
    const message = Buffer.from(data)
    if (stage === "version") {
      stage = "security"
      socket.send(Buffer.from([1, auth === "password" ? 2 : auth === "unsupported" ? 22 : 1]))
    } else if (stage === "security") {
      if (auth === "unsupported") return
      stage = auth === "password" ? "password" : "init"
      socket.send(auth === "password" ? Buffer.alloc(16, 7) : Buffer.alloc(4))
    } else if (stage === "password") {
      // The browser handles the synthetic VNC challenge. No password or
      // response bytes are retained in the simulated server.
      if (message.length !== 16) return
      peer.replies++
      stage = "init"
      socket.send(Buffer.alloc(4))
    } else if (stage === "init") {
      peer.shared = message[0] === 1
      stage = "connected"
      socket.send(serverInit())
    } else if (message[0] === 3 && !peer.pixels) {
      peer.pixels = true
      socket.send(rawFrame())
    } else if (message[0] === 4) {
      peer.keys.push([message[1], message.readUInt32BE(4)])
    } else if (message[0] === 5) {
      peer.buttons.push(message[1])
    } else if (message[0] === 6) {
      peer.clipboard = true
    }
  })
  socket.send(Buffer.from("RFB 003.008\n"))
  return peer
}

async function setup(page: Page, auth: Auth = "none") {
  const { inventory } = await mockVMs(page)
  const guest = inventory.machines.find((vm) => vm.provider === "libvirt")!
  guest.display = "vnc"
  guest.console = undefined
  const peers: ReturnType<typeof simulateDisplay>[] = []
  await page.routeWebSocket("**/api/v1/vms/**/display**", (socket) => {
    peers.push(simulateDisplay(socket, auth))
  })
  // Playwright puts the routed WebSocket methods on a parent prototype.
  // noVNC checks only the socket and its immediate prototype. Expose the
  // same descriptors there, leaving all frame handling to Playwright.
  await page.addInitScript(() => {
    const prototype = WebSocket.prototype
    for (const key of ["send", "close", "binaryType", "onerror", "onmessage", "onopen"]) {
      if (Object.hasOwn(prototype, key)) continue
      const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(prototype), key)
      if (descriptor) Object.defineProperty(prototype, key, descriptor)
    }
  })
  return { guest, peers }
}

async function connected(page: Page) {
  await expect(button(page, "Focus display")).toBeEnabled({ timeout: 20_000 })
  await expect
    .poll(() =>
      screen(page).evaluate((el: HTMLCanvasElement) =>
        Array.from(el.getContext("2d")!.getImageData(0, 0, 1, 1).data),
      ),
    )
    .toEqual(pixel)
}

async function option(page: Page, name: string) {
  await button(page, "Display options").click()
  await menu(page, name).click()
}

test("a display-only VM opens one reviewed RFB connection and releases guest input", async ({
  page,
}) => {
  test.slow()
  const { guest, peers } = await setup(page)
  await page.goto(details)
  await button(page, "Open console").click()
  const connect = button(page, "Connect to display")
  await expect(connect).toBeVisible()
  expect(peers).toHaveLength(0)
  await connect.click()
  await connected(page)
  expect(peers).toHaveLength(1)
  const peer = peers[0]
  const url = new URL(peer.socket.url())
  expect(url.pathname).toBe("/api/v1/vms/libvirt/build/display")
  expect(Array.from(url.searchParams)).toEqual([["targetToken", vmTarget(guest)]])
  expect(peer.shared).toBe(true)
  await expect(screen(page)).not.toBeFocused()
  await screen(page).click()
  await expect.poll(() => peer.buttons).toContain(1)
  const focus = button(page, "Focus display")
  await focus.click()
  await expect(screen(page)).toBeFocused()
  await page.keyboard.press("a")
  await page.keyboard.press("Escape")
  await expect(focus).toBeFocused()
  await expect
    .poll(() => peer.keys)
    .toEqual([
      [1, 97],
      [0, 97],
    ])
  await option(page, "Use actual size")
  await expect.poll(() => screen(page).evaluate((el) => el.clientWidth)).toBe(width)
  await option(page, "Fit to window")
  await expect.poll(() => screen(page).evaluate((el) => el.clientWidth)).toBeGreaterThan(width)
  await option(page, "View only")
  await expect(focus).toBeDisabled()
  await screen(page).click()
  await expect(screen(page)).not.toBeFocused()
  await option(page, "Allow input")
  await option(page, "Send Ctrl+Alt+Del")
  const confirm = page.getByRole("dialog")
  await expect(confirm).toContainText("restart")
  expect(peer.keys).toHaveLength(2)
  await confirm.getByRole("button", { name: "Send keys" }).click()
  await expect
    .poll(() => peer.keys.slice(2))
    .toEqual([
      [1, 0xffe3],
      [1, 0xffe9],
      [1, 0xffff],
      [0, 0xffff],
      [0, 0xffe9],
      [0, 0xffe3],
    ])
  await button(page, "Disconnect").click()
  await expect(connect).toBeVisible()
  await expect.poll(() => peer.closed).toBe(true)
  expect(peer.text).toBe(false)
  expect(peer.clipboard).toBe(false)
})

test("the VNC password stays out of the URL and storage and is requested again on reconnect", async ({
  page,
}) => {
  test.slow()
  const { guest, peers } = await setup(page, "password")
  guest.console = "serial"
  guest.ssh = ["10.1.2.3"]
  await page.goto(details + "?tab=console")
  const method = (name: string) => page.getByRole("radio", { name, exact: true })
  await expect(method("Display")).toBeChecked()
  await method("Serial console").click()
  await expect(button(page, "Connect")).toBeVisible()
  await method("SSH").click()
  await expect(button(page, "Connect with SSH")).toBeDisabled()
  await method("Display").click()
  expect(peers).toHaveLength(0)
  await button(page, "Connect to display").click()
  const password = page.getByLabel("VNC password", { exact: true })
  await expect(password).toBeVisible({ timeout: 20_000 })
  const secret = "T3stVNC!"
  await password.fill(secret)
  await button(page, "Sign in").click()
  await connected(page)
  await expect(password).toHaveCount(0)
  const peer = peers[0]
  expect(peer.replies).toBe(1)
  expect(peer.socket.url()).not.toContain(secret)
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
    secret,
  )
  await expect(page.locator("body")).not.toContainText(secret)
  await peer.socket.close()
  await expect(button(page, "Reconnect")).toBeVisible()
  expect(peers).toHaveLength(1)
  await button(page, "Reconnect").click()
  await expect(password).toHaveValue("")
  expect(peers[1].replies).toBe(0)
  await button(page, "Disconnect").click()
  await expect.poll(() => peers[1].closed).toBe(true)
})

test("an unsupported authentication request closes without collecting credentials", async ({
  page,
}) => {
  const { peers } = await setup(page, "unsupported")
  await page.goto(details + "?tab=console")
  await button(page, "Connect to display").click()
  await expect(page.getByText(/unsupported VNC sign-in method/)).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => peers[0]?.closed).toBe(true)
  await expect(page.getByLabel("VNC password", { exact: true })).toHaveCount(0)
})

test("the guest receives only the confirmed character from a composition", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Composition is driven through Chromium’s DevTools.")
  const { peers } = await setup(page)
  await page.goto(details + "?tab=console")
  await button(page, "Connect to display").click()
  await connected(page)
  await option(page, "Show keyboard input")
  const input = page.getByRole("textbox", { name: "Guest keyboard" })
  await input.focus()
  const ime = await page.context().newCDPSession(page)
  await ime.send("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 })
  await page.keyboard.press("Enter")
  await ime.send("Input.insertText", { text: "你" })
  await ime.detach()
  await expect(input).toHaveValue("")
  await page.keyboard.insertText("!")
  await expect
    .poll(() => peers[0].keys)
    .toEqual([
      [1, 0x01004f60],
      [0, 0x01004f60],
      [1, 33],
      [0, 33],
    ])
})

test("a phone can type without a clipboard, switch tabs safely and drop a stale display", async ({
  page,
}) => {
  test.slow()
  await page.setViewportSize({ width: 320, height: 780 })
  const { guest, peers } = await setup(page)
  await page.goto(details + "?tab=console")
  await button(page, "Connect to display").click()
  await connected(page)
  const peer = peers[0]
  await option(page, "Show keyboard input")
  const input = page.getByRole("textbox", { name: "Guest keyboard" })
  await input.focus()
  await page.keyboard.insertText("y")
  await expect(input).toHaveValue("")
  await expect
    .poll(() => peer.keys)
    .toEqual([
      [1, 121],
      [0, 121],
    ])
  await expect(screen(page)).toBeInViewport()
  expect(
    await page
      .locator('[data-slot="page"]')
      .last()
      .evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
  await choosePageView(page, "Overview")
  await expect(screen(page)).toBeHidden()
  await screen(page).dispatchEvent("keydown", { key: "p", code: "KeyP" })
  await choosePageView(page, "Console")
  await expect(screen(page)).toBeVisible()
  await expect(screen(page)).not.toBeFocused()
  expect(peer.keys).toHaveLength(2)
  expect(peers).toHaveLength(1)
  guest.targetToken = "different-machine"
  await button(page, "More actions for build").click()
  await menu(page, "Refresh").click()
  await expect.poll(() => peer.closed).toBe(true)
  await expect(page.getByText(/Available connections changed/)).toBeVisible()
  expect(peers).toHaveLength(1)
})
