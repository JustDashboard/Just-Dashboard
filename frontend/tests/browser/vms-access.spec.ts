import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { choosePageView } from "./page-views"
import { expectPressBox } from "./press-box"
import { INCUS_ID, mockVMs, vmTarget } from "./vms-fixture"
import type { Job, VMSetup } from "../../src/lib/types"

test.use({ viewport: { width: 1440, height: 900 } })

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const submit = (page: Page, name: string) =>
  page.getByRole("dialog").getByRole("button", { name, exact: true }).click()

async function noStoredCredential(page: Page, credential: string) {
  expect(page.url()).not.toContain(credential)
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
    credential,
  )
  await expect(page.locator("body")).not.toContainText(credential)
}

test("provider installation reviews the actual changes and sends only the approved plan", async ({
  page,
}) => {
  const { inventory, jobs } = await mockVMs(page)
  const provider = inventory.providers.find((p) => p.id === "incus")!
  provider.status = "missing"
  const setup: VMSetup = {
    provider: "incus",
    method: "apt",
    canInstall: true,
    reason: "Review the additions.",
    kvm: true,
    toolDetected: false,
    packages: ["incus"],
    requirements: ["A package index"],
    nextSteps: ["Configure storage."],
    docsURL: "https://linuxcontainers.org/incus/",
    command: "/usr/bin/apt-get install incus",
    plan: "reviewed-plan",
    additions: [
      { name: "incus", version: "6.1", architecture: "amd64" },
      { name: "dnsmasq-base", version: "2.90", architecture: "amd64" },
    ],
  }
  const recorded: unknown[] = []
  const job: Job = {
    id: "incus-install",
    title: "Installing Incus",
    kind: "packages.install",
    target: "incus",
    startedAt: new Date().toISOString(),
    exitCode: 0,
    lines: 1,
    status: "running",
    capability: "system.admin",
  }
  await page.route("**/api/v1/vms/incus/setup", (route) => route.fulfill({ json: setup }))
  await page.route("**/api/v1/vms/incus/install", async (route) => {
    recorded.push(route.request().postDataJSON())
    jobs.unshift(job)
    await route.fulfill({ status: 202, json: job })
  })
  await page.routeWebSocket("**/api/v1/jobs/incus-install/stream**", (socket) => {
    socket.send(
      JSON.stringify({
        type: "output",
        data: [
          { seq: 1, stream: "status", text: "Applying verified package plan", at: job.startedAt },
        ],
      }),
    )
    provider.status = "ready"
    job.status = "succeeded"
    job.endedAt = new Date().toISOString()
    socket.send(JSON.stringify({ type: "job", data: job }))
  })
  await page.goto("/vms/incus")
  await button(page, "Install Incus").click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("list", { name: "Packages to install" })).toContainText(
    "dnsmasq-base · 2.90 · amd64",
  )
  await expect(dialog).toContainText("incus · 6.1 · amd64")
  expect(recorded).toEqual([])
  await submit(page, "Cancel")
  expect(recorded).toEqual([])
  await button(page, "Install Incus").click()
  await submit(page, "Install")
  await expect.poll(() => recorded).toEqual([{ plan: "reviewed-plan" }])
  await expect(page.getByText("Provider setup", { exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Open api on Incus in default" })).toBeVisible()
  await expect(button(page, "Install Incus")).toHaveCount(0)
})

test("connection form binds credentials to a session and revision and forgets them after save", async ({
  page,
}) => {
  const { inventory } = await mockVMs(page)
  const provider = inventory.providers.find((p) => p.id === "gce")!
  const fields = [
    { key: "serviceAccount", label: "Service account document", secret: true, multiline: true },
  ]
  provider.fields = fields
  provider.setupUrl = "https://cloud.google.com/compute/"
  const token = "fixture-temporary-secret"
  const document = JSON.stringify({ private_key: token }, null, 2) + "\n"
  const calls: unknown[] = []
  await page.route("**/api/v1/vms/gce/connection", async (route) => {
    const req = route.request()
    calls.push([req.method(), req.postDataJSON()])
    if (req.method() === "PUT") {
      provider.connected = true
      provider.status = "ready"
      provider.revision = calls.length === 1 ? "one" : "two"
    } else {
      provider.connected = false
      provider.status = "disconnected"
      delete provider.revision
    }
    await route.fulfill({ status: 204 })
  })
  await page.goto("/vms/gce")
  const submitForm = button(page, "Connect account")
  await expect(submitForm).toBeDisabled()
  const pick = page.getByLabel("Choose Service account document file", { exact: true })
  const upload = (text: string) =>
    pick.setInputFiles({
      name: "test-credentials.json",
      mimeType: "application/json",
      buffer: Buffer.from(text),
    })
  await upload(document)
  await expect(submitForm).toBeEnabled()
  await noStoredCredential(page, token)
  // An incomplete edit must not submit the earlier file behind the mask.
  await page.locator("input[aria-label='Service account document']").fill("partial")
  await expect(page.getByText("Paste the complete document or choose a file.")).toBeVisible()
  await expect(submitForm).toBeDisabled()
  await expect(page.getByText("Document ready", { exact: true })).toHaveCount(0)
  await upload(document)
  await submitForm.click()
  const fold = page.getByText("Cloud connection", { exact: true })
  await fold.click()
  await expect(page.getByText("Document ready", { exact: true })).toHaveCount(0)
  await expect(button(page, "Replace connection")).toBeDisabled()
  await upload(document + " ")
  await button(page, "Replace connection").click()
  await expect.poll(() => calls.length).toBe(2)
  await expect(button(page, "Disconnect")).toBeHidden()
  await fold.click()
  await button(page, "Disconnect").click()
  await expect(page.getByRole("dialog")).toContainText("Existing VMs keep running")
  await submit(page, "Disconnect")
  await expect(submitForm).toBeDisabled()
  expect(calls).toEqual([
    ["PUT", { credentials: { serviceAccount: document }, revision: "", draft: "session-1" }],
    [
      "PUT",
      { credentials: { serviceAccount: document + " " }, revision: "one", draft: "session-1" },
    ],
    ["DELETE", { revision: "two" }],
  ])
  await noStoredCredential(page, token)
})

test("an unreadable connection permits confirmed removal without sending new credentials", async ({
  page,
}) => {
  const { inventory } = await mockVMs(page)
  const provider = inventory.providers.find((p) => p.id === "aws")!
  provider.status = "unavailable"
  provider.fields = undefined
  provider.message = "Check the server key."
  const removed: unknown[] = []
  await page.route("**/api/v1/vms/aws/connection", async (route) => {
    removed.push([route.request().method(), route.request().postDataJSON()])
    await route.fulfill({ status: 204 })
  })
  await page.goto("/vms/aws")
  await expect(page.getByText("Saved credentials cannot be opened")).toBeVisible()
  await expect(button(page, "Replace connection")).toHaveCount(0)
  await button(page, "Disconnect").click()
  expect(removed).toEqual([])
  await submit(page, "Disconnect")
  await expect.poll(() => removed).toEqual([["DELETE", { revision: "account-v1" }]])
})

test("a delayed key file cannot reappear after a subsequent paste and clear", async ({ page }) => {
  const { inventory } = await mockVMs(page)
  const provider = inventory.providers.find((p) => p.id === "gce")!
  provider.fields = [{ key: "document", label: "Account key", secret: true, multiline: true }]
  await page.addInitScript(() => {
    File.prototype.text = () =>
      new Promise<string>((resolve) => {
        window.addEventListener("finish-file", () => resolve("discarded-file"), { once: true })
      })
  })
  await page.goto("/vms/gce")
  await page.getByLabel("Choose Account key file").setInputFiles({
    name: "delayed",
    mimeType: "text/plain",
    buffer: Buffer.from("discarded-file"),
  })
  await page.locator("input[aria-label='Account key']").evaluate((el) => {
    const data = new DataTransfer()
    data.setData("text/plain", "subsequent-paste")
    // Firefox discards the clipboardData argument on a synthetic paste event.
    const paste = new ClipboardEvent("paste", { bubbles: true, cancelable: true })
    Object.defineProperty(paste, "clipboardData", { value: data })
    el.dispatchEvent(paste)
  })
  await expect(page.getByText("Document ready")).toBeVisible()
  await button(page, "Clear").click()
  await page.evaluate(async () => {
    window.dispatchEvent(new Event("finish-file"))
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await expect(page.getByText("Document ready")).toHaveCount(0)
  await expect(button(page, "Connect account")).toBeDisabled()
})

for (const width of [390, 1440]) {
  test(`exploring console methods keeps the SSH draft at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const { inventory } = await mockVMs(page)
    const guest = inventory.machines.find((vm) => vm.id === INCUS_ID)!
    guest.keySSH = guest.ssh
    await page.goto(`/vms/incus/${INCUS_ID}?tab=console`)
    const method = (name: string) => page.getByRole("radio", { name, exact: true })
    await method("SSH").click()
    await method("Private key").click()
    const fingerprint = page.getByRole("textbox", { name: "Guest host fingerprint" })
    const draft = "SHA256:" + "A".repeat(43)
    await fingerprint.fill(draft)
    if (width === 390) {
      const file = page.getByLabel("Choose SSH private key file")
      await file.scrollIntoViewIfNeeded()
      await expectPressBox(file)
    }

    for (const [selected, next] of [
      ["SSH", "Guest shell"],
      ["Private key", "Password"],
    ]) {
      await method(selected).press("ArrowLeft")
      await expect(method(next)).toBeFocused()
      await expect(method(selected)).toBeChecked()
      await expect(fingerprint).toHaveValue(draft)
    }
    await page.keyboard.press("Space")
    await expect(method("Password")).toBeChecked()
    await expect(fingerprint).toHaveCount(0)
    await method("Password").press("ArrowRight")
    await expect(method("Private key")).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(fingerprint).toHaveValue("")
  })
}

async function keyLogin(page: Page) {
  test.setTimeout(60_000)
  const { inventory } = await mockVMs(page)
  const guest = inventory.machines.find((vm) => vm.id === INCUS_ID)!
  guest.keySSH = guest.ssh
  guest.consoleIdentity = "incus-guest"
  const sessions: WebSocketRoute[] = []
  const input: string[] = []
  const control: { type: string; key?: unknown }[] = []
  await page.routeWebSocket("**/api/v1/vms/**/console**", (socket) => {
    sessions.push(socket)
    socket.onMessage((msg) => {
      if (typeof msg === "string") control.push(JSON.parse(msg))
      else input.push(Buffer.from(msg).toString("utf8"))
    })
  })
  await page.goto("/vms/incus/" + INCUS_ID + "?tab=console")
  const body = page.locator('[data-slot="page"]').last()
  await body.getByText("SSH", { exact: true }).click()
  await body.getByText("Private key", { exact: true }).click()
  const key = {
    privateKey: "fixture-private-key\nmultiline\n",
    fingerprint: "SHA256:" + "A".repeat(43),
    passphrase: "fixture-transient-word",
  }
  await page.getByRole("textbox", { name: "SSH username" }).fill("ubuntu")
  await page.getByRole("textbox", { name: "Guest host fingerprint" }).fill(key.fingerprint)
  await page.getByLabel("Choose SSH private key file").setInputFiles({
    name: "test-key",
    mimeType: "text/plain",
    buffer: Buffer.from(key.privateKey),
  })
  await page.locator("#vm-key-passphrase").fill(key.passphrase)
  expect(sessions).toHaveLength(0)
  await button(page, "Connect with SSH").click()
  // The first terminal loads xterm, its add-ons and its CSS on demand.
  await expect(page.locator(".xterm-helper-textarea").last()).toBeAttached({ timeout: 20_000 })
  await expect.poll(() => sessions.length).toBe(1)
  const socket = sessions[0]
  const query = new URL(socket.url()).searchParams
  expect(query.get("targetToken")).toBe(vmTarget(guest))
  expect(query.get("address")).toBe(guest.ssh![0])
  expect(query.get("auth")).toBe("key")
  for (const secret of ["fixture-private-key", key.passphrase]) {
    expect(socket.url()).not.toContain(secret)
    await noStoredCredential(page, secret)
  }
  return {
    socket,
    guest,
    key,
    input,
    sessions,
    control,
    answers: () => control.filter((msg) => msg.type === "vm-login-key"),
  }
}

test("key SSH sends one challenge response, gates terminal input and requires a fresh login", async ({
  page,
}) => {
  const { socket, key, input, answers, sessions } = await keyLogin(page)
  const keyboard = page.locator(".xterm-helper-textarea").last()
  await keyboard.focus()
  await page.keyboard.type("early")
  expect(answers()).toEqual([])
  const challenge = JSON.stringify({ type: "vm-login-key" })
  socket.send(challenge)
  await expect.poll(answers).toEqual([{ type: "vm-login-key", key }])
  await page.keyboard.type("id")
  await expect.poll(() => input.join("")).toBe("id")
  socket.send(challenge)
  await button(page, "Enter key again").click()
  expect(answers()).toHaveLength(1)
  expect(sessions).toHaveLength(1)
  await expect(page.getByText("Document ready")).toHaveCount(0)
  await expect(page.locator("#vm-key-passphrase")).toHaveValue("")
  await expect(button(page, "Connect with SSH")).toBeDisabled()
})

test("an SSH connection closed before the challenge cannot reuse a pending key", async ({
  page,
}) => {
  const { socket, answers, sessions } = await keyLogin(page)
  await socket.close()
  await button(page, "Enter key again").click()
  expect(answers()).toHaveLength(0)
  expect(sessions).toHaveLength(1)
  await expect(page.getByText("Document ready")).toHaveCount(0)
  await expect(button(page, "Connect with SSH")).toBeDisabled()
})

async function refreshGuest(page: Page) {
  await button(page, "More actions for api").click()
  await page.getByRole("menuitem", { name: "Refresh", exact: true }).click()
}

test("a hidden SSH session closes if its login method goes away", async ({ page }) => {
  const { socket, guest, answers, sessions } = await keyLogin(page)
  let closed = false
  socket.onClose(() => {
    closed = true
  })
  await choosePageView(page, "Overview")
  guest.keySSH = []
  await refreshGuest(page)
  await expect.poll(() => closed).toBe(true)
  await choosePageView(page, "Console")
  await expect(page.getByText(/Available connections changed/)).toBeVisible()
  expect(answers()).toEqual([])
  expect(sessions).toHaveLength(1)
})

test("a conflicting detail refresh closes even a hidden SSH session", async ({ page }) => {
  const { socket, sessions } = await keyLogin(page)
  let closed = false
  socket.onClose(() => {
    closed = true
  })
  await choosePageView(page, "Overview")
  await page.route("**/api/v1/vms/incus/" + INCUS_ID, (route) =>
    route.fulfill({
      status: 409,
      json: { error: { code: "vm_conflict", message: "This machine has changed." } },
    }),
  )
  await refreshGuest(page)
  await expect.poll(() => closed).toBe(true)
  await expect(page.locator(".xterm-helper-textarea")).toHaveCount(0)
  expect(sessions).toHaveLength(1)
})

test("a shell survives a new snapshot, reconnects with a fresh token and closes on replacement", async ({
  page,
}) => {
  const { inventory } = await mockVMs(page)
  const guest = inventory.machines.find((vm) => vm.id === INCUS_ID)!
  guest.consoleIdentity = "first"
  let closed = false
  const sockets: WebSocketRoute[] = []
  await page.routeWebSocket("**/api/v1/vms/**/console**", (socket) => {
    sockets.push(socket)
    socket.onClose(() => {
      closed = true
    })
  })
  await page.goto("/vms/incus/" + INCUS_ID + "?tab=console")
  await button(page, "Connect").click()
  await expect.poll(() => sockets.length, { timeout: 20_000 }).toBe(1)
  guest.snapshots = [{ id: "one", name: "before" }]
  guest.os = "Updated guest reading"
  await refreshGuest(page)
  await expect(page.getByText("Updated guest reading").first()).toBeVisible()
  await expect(button(page, "Disconnect")).toBeVisible()
  expect(closed).toBe(false)
  expect(sockets).toHaveLength(1)
  const firstToken = new URL(sockets[0].url()).searchParams.get("targetToken")
  expect(firstToken).not.toBe(vmTarget(guest))
  await sockets[0].close()
  await button(page, "Reconnect").click()
  await expect.poll(() => sockets.length, { timeout: 20_000 }).toBe(2)
  expect(new URL(sockets[1].url()).searchParams.get("targetToken")).toBe(vmTarget(guest))
  closed = false
  guest.consoleIdentity = "second"
  await refreshGuest(page)
  await expect.poll(() => closed).toBe(true)
  await expect(page.getByText(/Available connections changed/)).toBeVisible()
  expect(sockets).toHaveLength(2)
})

test("setup actions fit a 320px viewport with 200 percent text", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 })
  const { inventory } = await mockVMs(page)
  const provider = inventory.providers.find((p) => p.id === "gce")!
  provider.setupUrl = "https://cloud.google.com/compute/"
  await page.goto("/vms/gce")
  const link = page.getByRole("link", { name: "Provider documentation" })
  await expect(link).toBeVisible()
  await page.addStyleTag({ content: "html {font-size:200% !important}" })
  for (const item of [link, button(page, "Connect account")]) {
    const rect = await item.boundingBox()
    expect(rect!.x).toBeGreaterThanOrEqual(0)
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(320)
    expect(await item.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  }
})
