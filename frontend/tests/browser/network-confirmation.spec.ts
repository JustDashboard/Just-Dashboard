import { choosePageView } from "./page-views"
import { risen } from "./risen"
import { expect, test, type Page } from "@playwright/test"
import { json, mockNetwork } from "./network-fixture"
import { mockNetworkWrites, overrides } from "./network-dns-fixture"

const pendingChange = () => ({
  id: "pending-browser-one",
  phase: "awaiting_confirmation",
  generation: "a".repeat(64),
  updatedAt: new Date().toISOString(),
  appliedAt: new Date(Date.now() - 1000).toISOString(),
  expiresAt: new Date(Date.now() + 90_000).toISOString(),
  ownerUserId: 1,
  watchdog: "armed",
  runtime: "applied",
  persistence: "written",
  boot: "enabled",
})

async function setup(page: Page, initiallyPending = false) {
  const state = {
    available: true,
    owned: initiallyPending,
    change: initiallyPending ? pendingChange() : null,
  }
  const connection = { fails: false }
  await mockNetwork(page, [], {
    overrides: { ...overrides, "/network/traffic/live": { now: 0, series: {} } },
  })
  await mockNetworkWrites(page, [])
  await page.route("**/api/v1/network/changes/current", async (route) => {
    if (connection.fails) return route.abort("connectionfailed")
    return json(route, state)
  })
  return { state, connection }
}

const banner = (page: Page) =>
  page.getByRole("complementary", { name: "Network change confirmation" })

test("a supported mutation opts in and requires a received response before explicit confirmation", async ({
  page,
}) => {
  const { state } = await setup(page)
  let applyHeader: string | undefined
  await page.route("**/api/v1/network/shaping/ens3", async (route) => {
    applyHeader = route.request().headers()["x-jd-network-apply"]
    state.change = pendingChange()
    state.owned = true
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "X-JD-Network-Change": state.change.id },
      body: JSON.stringify({ output: "ok" }),
    })
  })
  let releaseResponse = () => {}
  const responseGate = new Promise<void>((resolve) => {
    releaseResponse = resolve
  })
  const challenge = "received-response".padEnd(64, "a")
  let verifications = 0
  let confirmations = 0
  await page.route("**/api/v1/network/changes/*/verify", async (route) => {
    verifications += 1
    await responseGate
    return json(route, { challenge, verifiedAt: new Date().toISOString() })
  })
  await page.route("**/api/v1/network/changes/*/confirm", async (route) => {
    confirmations += 1
    expect(route.request().postDataJSON()).toEqual({ challenge })
    expect(route.request().headers()["x-jd-network-apply"]).toBeUndefined()
    state.change = { ...state.change!, phase: "confirmed", watchdog: "completed" }
    return json(route, state.change)
  })

  await page.goto("/network/traffic?tab=shaping")
  // The guard is on without being asked for, and its switch is not on the
  // page: with nothing pending the shell's notice draws nothing at all.
  await expect(
    page.getByRole("switch", { name: "Require network reconnection confirmation" }),
  ).toHaveCount(0)
  await expect(banner(page)).toHaveCount(0)
  await page.getByRole("button", { name: "Edit the limits on ens3" }).click()
  const sheet = page.getByRole("dialog")
  await sheet.getByRole("button", { name: "Use cake" }).click()
  await sheet.getByLabel("Upload limit").fill("20")
  await sheet.getByRole("button", { name: "Apply", exact: true }).click()
  await expect.poll(() => applyHeader).toBe("pending")
  await expect(banner(page)).toContainText("Network change is awaiting confirmation")
  await expect(banner(page)).toContainText("Deadline:")
  const confirm = banner(page).getByRole("button", { name: "Confirm network change", exact: true })
  await expect(confirm).toBeDisabled()
  await banner(page).getByRole("button", { name: "Verify reconnection", exact: true }).click()
  await expect.poll(() => verifications).toBe(1)
  await expect(confirm).toBeDisabled()
  expect(confirmations).toBe(0)
  releaseResponse()
  await expect(confirm).toBeEnabled()
  expect(confirmations).toBe(0)
  await confirm.click()
  await expect(banner(page)).toContainText("Network change confirmed")
  expect(confirmations).toBe(1)
})

test("pending changes remain visible outside Network and expire without a success claim", async ({
  page,
}) => {
  const { state } = await setup(page, true)
  state.change!.expiresAt = new Date(Date.now() - 1000).toISOString()
  await page.goto("/account/keys")
  await expect(banner(page)).toContainText("The recovery deadline has passed")
  await expect(banner(page).getByRole("button", { name: "Confirm network change" })).toBeDisabled()
  await expect(
    page.getByRole("switch", { name: "Require network reconnection confirmation" }),
  ).toHaveCount(0)
  await expect(banner(page)).not.toContainText("Previous network settings restored")
  state.change = {
    ...state.change!,
    phase: "recovered",
    watchdog: "recovered",
    runtime: "restored",
    persistence: "restored",
  }
  await expect(banner(page)).toContainText("Previous network settings restored")
})

test("an unavailable dashboard response retains pending status and cannot enable confirmation", async ({
  page,
}) => {
  const { state, connection } = await setup(page, true)
  await page.route("**/api/v1/network/changes/*/verify", (route) => route.abort("connectionfailed"))
  await page.goto("/network/traffic")
  await expect(banner(page)).toContainText("Network change is awaiting confirmation")
  connection.fails = true
  await banner(page).getByRole("button", { name: "Verify reconnection", exact: true }).click()
  await expect(banner(page).getByRole("button", { name: "Confirm network change" })).toBeDisabled()
  await expect(banner(page)).toContainText("The last known status is shown")
  await expect(banner(page)).toContainText("Network change is awaiting confirmation")
  connection.fails = false
  state.change = {
    ...state.change!,
    phase: "degraded",
    recoveryErrors: ["Could not restore the captured queue"],
  } as typeof state.change
  await expect(banner(page)).toContainText("Network recovery incomplete")
  await expect(banner(page)).toContainText("Could not restore the captured queue")
})

test("a change put back only in part offers its owner the restore again", async ({ page }) => {
  // A degraded change holds every later change (an SSH save answers
  // ssh_change_pending) until a restore succeeds: the banner is the way out.
  const { state } = await setup(page, true)
  state.change = {
    ...pendingChange(),
    subsystem: "sshd",
    phase: "degraded",
    watchdog: "recovered",
    recoveryErrors: ["systemctl restart ssh.socket: failed"],
  } as typeof state.change
  let recovered = ""
  let attempts = 0
  await page.route("**/api/v1/network/changes/*/recover", (route) => {
    recovered = new URL(route.request().url()).pathname
    attempts += 1
    if (attempts === 1) {
      // Failing again rewrites the journal's errors: the notice reads them.
      state.change = {
        ...state.change!,
        recoveryErrors: ["restart ssh.socket: failed again"],
      } as typeof state.change
      return json(
        route,
        {
          error: {
            code: "refused",
            message: "SSH recovery needs attention: restart ssh.socket: failed again",
          },
        },
        422,
      )
    }
    state.change = { ...state.change!, phase: "recovered" } as typeof state.change
    return json(route, state.change)
  })
  await page.goto("/network/traffic")
  await expect(banner(page)).toContainText("SSH recovery incomplete")
  await expect(banner(page)).toContainText("The host tries again at every boot")
  await banner(page).getByRole("button", { name: "Restore again" }).click()
  const dialog = page.getByRole("dialog", { name: "Restore previous SSH configuration" })
  await expect(dialog).toContainText("Try the restore again")
  await dialog.getByRole("button", { name: "Restore settings" }).click()
  await expect.poll(() => recovered).toBe("/api/v1/network/changes/pending-browser-one/recover")
  // Failed again: the question stays open and the notice shows the new error.
  // The open question hides the page from the accessibility tree, so the
  // notice is read by its element.
  await expect(dialog).toBeVisible()
  await expect(page.locator('aside[aria-label="Network change confirmation"]')).toContainText(
    "restart ssh.socket: failed again",
  )
  await dialog.getByRole("button", { name: "Restore settings" }).click()
  await expect(banner(page)).toContainText("Previous SSH configuration restored")

  // Another administrator is told who can, and offered nothing to press.
  state.owned = false
  state.change = { ...state.change!, phase: "degraded" } as typeof state.change
  await page.reload()
  await expect(banner(page)).toContainText("The administrator who applied it can restore again")
  await expect(banner(page).getByRole("button", { name: "Restore again" })).toHaveCount(0)
})

test("an SSH change that stopped before writing does not claim a restore", async ({ page }) => {
  // The watchdog, or the apply itself, settled it with nothing written.
  const { state } = await setup(page, true)
  state.change = {
    ...pendingChange(),
    subsystem: "sshd",
    phase: "recovered",
    watchdog: "recovered",
    runtime: "not_applied",
    persistence: "not_written",
  } as typeof state.change
  await page.goto("/network/traffic")
  await expect(banner(page)).toContainText("SSH change not applied")
  await expect(banner(page)).toContainText("nothing needed restoring")
  await expect(banner(page)).not.toContainText("restored")
})

test("a change put back only in part whose owner is gone is offered to another administrator", async ({
  page,
}) => {
  // The account that applied it was removed or demoted: without this the
  // change would hold every later change until a reboot.
  const { state } = await setup(page, true)
  Object.assign(state, { owned: false, orphaned: true })
  state.change = {
    ...pendingChange(),
    subsystem: "sshd",
    phase: "degraded",
    watchdog: "recovered",
    recoveryErrors: ["systemctl restart ssh.socket: failed"],
  } as typeof state.change
  let recovered = 0
  await page.route("**/api/v1/network/changes/*/recover", (route) => {
    recovered += 1
    state.change = { ...state.change!, phase: "recovered" } as typeof state.change
    return json(route, state.change)
  })
  await page.goto("/network/traffic")
  await expect(banner(page)).toContainText("can no longer restore it, so restore again now")
  await expect(banner(page)).not.toContainText("The administrator who applied it can")
  await banner(page).getByRole("button", { name: "Restore again" }).click()
  await page
    .getByRole("dialog", { name: "Restore previous SSH configuration" })
    .getByRole("button", { name: "Restore settings" })
    .click()
  await expect.poll(() => recovered).toBe(1)
  await expect(banner(page)).toContainText("Previous SSH configuration restored")
})

test("a change put back only in part that records no owner names no account", async ({ page }) => {
  // An immediate change's journal records no owner, and any administrator
  // who may can restore it: the words must not speak of an account.
  const { state } = await setup(page, true)
  Object.assign(state, { owned: false, orphaned: true })
  state.change = {
    ...pendingChange(),
    phase: "degraded",
    watchdog: "recovered",
    ownerUserId: 0,
    recoveryErrors: ["ip route replace: failed"],
  } as typeof state.change
  await page.goto("/network/traffic")
  await expect(banner(page)).toContainText(
    "The host tries again at every boot, or restore again now.",
  )
  await expect(banner(page)).not.toContainText("The account that applied it")
  await expect(banner(page).getByRole("button", { name: "Restore again" })).toBeVisible()
})

test("another administrator sees pending recovery evidence without owner actions", async ({
  page,
}) => {
  const { state } = await setup(page, true)
  state.owned = false
  await page.goto("/network/traffic")
  await expect(banner(page)).toContainText(
    "The administrator who applied this change must reconnect",
  )
  await expect(banner(page).getByRole("button", { name: "Verify reconnection" })).toHaveCount(0)
  await expect(banner(page).getByRole("button", { name: "Confirm network change" })).toHaveCount(0)
})

test("verification shows the access boundary after the change and names what was lost", async ({
  page,
}) => {
  await setup(page, true)
  const challenge = "received-response".padEnd(64, "b")
  await page.route("**/api/v1/network/changes/*/verify", (route) =>
    json(route, {
      challenge,
      verifiedAt: new Date().toISOString(),
      boundary: {
        before: true,
        lost: 1,
        checks: [],
        changes: [
          {
            id: "ingress",
            title: "Caddy is the only routable listener",
            before: "held",
            after: "held",
            detail: "Caddy holds port 8443.",
            lost: false,
          },
          {
            id: "tailnet",
            title: "The tailnet path is up",
            before: "held",
            after: "broken",
            detail:
              "The allowlist admits the tailnet and no tailscale interface is up on this host.",
            lost: true,
          },
        ],
      },
    }),
  )
  await page.goto("/network/traffic")
  await banner(page).getByRole("button", { name: "Verify reconnection", exact: true }).click()
  const after = banner(page).getByLabel("Access boundary after this change")
  await expect(after).toContainText("Caddy is the only routable listener")
  await expect(after).toContainText("lost")
  await expect(after).toContainText("no tailscale interface is up")
  await expect(
    banner(page).getByRole("button", { name: "Confirm anyway", exact: true }),
  ).toBeEnabled()
})

test("a pending SSH apply is confirmed through the same banner in SSH's words", async ({
  page,
}) => {
  const { state } = await setup(page, true)
  state.change = { ...pendingChange(), subsystem: "sshd", boot: "not_applicable" } as ReturnType<
    typeof pendingChange
  >
  await page.goto("/network/traffic")
  await expect(banner(page)).toContainText("SSH change is awaiting confirmation")
  await expect(banner(page)).toContainText("restore the previous SSH configuration")
  await expect(
    banner(page).getByRole("button", { name: "Confirm SSH change", exact: true }),
  ).toBeDisabled()
  state.change = { ...state.change!, phase: "recovered", watchdog: "recovered" }
  await expect(banner(page)).toContainText("Previous SSH configuration restored")
})

// Every Network page opens on its own title: the reconnection guard's switch
// was the first line of all nineteen, the read-only ones included. It is one
// row on the Network overview, last on the page, and turning it off there
// holds as the reader moves to the page that makes the change.
// Check Traffic with its full list and with its compact picker.
for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`a Network page opens on its title, and the guard is one row on the overview, at ${viewport.width}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport)
    await setup(page)
    const guard = page.getByRole("switch", { name: "Require network reconnection confirmation" })
    const top = async () => {
      await risen(page)
      const scroller = (await page.locator("[data-workspace-shell-scroll]").boundingBox())!
      const title = (await page.getByRole("heading", { level: 1 }).boundingBox())!
      return Math.round(title.y - scroller.y)
    }

    await page.goto("/network/traffic")
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Traffic")
    await expect(guard).toHaveCount(0)
    await expect(banner(page)).toHaveCount(0)
    const traffic = await top()
    // Nothing stands between the shell's edge and the page's own header.
    expect(traffic).toBeLessThan(80)

    await page.goto("/network")
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Network")
    expect(await top()).toBe(traffic)
    const panel = page.getByRole("region", { name: "Managed changes" })
    await expect(panel.getByText("Confirm managed changes after reconnecting")).toBeVisible()
    await expect(guard).toBeChecked()
    // Last on the page, under what the network is doing.
    const row = (await guard.boundingBox())!
    const topology = (await page.getByRole("heading", { name: "Topology" }).boundingBox())!
    expect(row.y).toBeGreaterThan(topology.y + topology.height)
    expect(row.height).toBeLessThanOrEqual(24)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
  })
}

test("the guard turned off on the overview holds on the page that makes the change", async ({
  page,
}) => {
  const { state } = await setup(page)
  let applyHeader: string | undefined = "unset"
  await page.route("**/api/v1/network/shaping/ens3", async (route) => {
    applyHeader = route.request().headers()["x-jd-network-apply"]
    return json(route, { output: "ok" })
  })
  await page.goto("/network")
  const guard = page.getByRole("switch", { name: "Require network reconnection confirmation" })
  await guard.uncheck()
  await expect(guard).not.toBeChecked()
  // By the rail, as a reader would: the choice is the tab's, not the page's.
  await page
    .getByRole("navigation", { name: "Sidebar" })
    .getByRole("link", { name: "Traffic" })
    .click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Traffic")
  await choosePageView(page, "Shaping")
  await page.getByRole("button", { name: "Edit the limits on ens3" }).click()
  const sheet = page.getByRole("dialog")
  await sheet.getByRole("button", { name: "Use cake" }).click()
  await sheet.getByLabel("Upload limit").fill("20")
  await sheet.getByRole("button", { name: "Apply", exact: true }).click()
  await expect.poll(() => applyHeader).toBeUndefined()
  expect(state.change).toBeNull()
})
