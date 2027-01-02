import { expect, test, type Page } from "@playwright/test"
import { N8N, mockContainerPage } from "./container-page-fixture"
import { mockOperate } from "./database-operate-fixture"
import { home, mockFiles } from "./files-fixture"
import { mockGitHubRepo } from "./github-repo-fixture"
import { iso, mockHost, now } from "./host-fixture"
import { type Answer, json, leaveAndChange, open, slowly } from "./instant-fixture"
import { mockDNSServicePage } from "./network-dns-services-fixture"
import { flowReport } from "./network-evidence-fixture"
import { mockNetwork } from "./network-fixture"
import { overrides } from "./network-gateway-fixture"
import { mockRuns } from "./network-runs-fixture"
import { mockOnboarding } from "./onboarding-fixture"
import { mockServices } from "./services-fixture"
import { mockSystemUsers } from "./system-users-fixture"

/**
 * A page opened again is drawn with what it said before (`instant-pages.spec.ts`), and somebody can
 * press a control on it before the server has answered. What is sent must then be made of what the
 * server has now: a write that saves a whole row or a whole list would otherwise put back what
 * somebody else changed in the meantime (`lib/current-row.ts`, `components/answered.tsx`).
 *
 * Each case leaves its page, changes something on the server from outside, comes back, and presses
 * while the page still stands on what it remembers.
 */

type Case = {
  name: string
  mock: (page: Page) => Promise<unknown>
  path: string
  /** What is there once the page has been drawn. */
  drawn: (page: Page) => ReturnType<Page["locator"]>
  /** The read that has changed when the page is opened again, and how. */
  read: string
  change: (answer: Answer) => void
  /** Pressed while that read has not answered yet. */
  press: (page: Page) => Promise<void>
  /** What is left to press once it has. */
  confirm?: (page: Page) => Promise<void>
  sent: { path: string; body: unknown }
}

const rule = {
  id: 3,
  kind: "disk_filling",
  params: { threshold: 85 },
  channels: [],
  enabled: true,
  createdAt: iso(now),
  updatedAt: iso(now),
}

const dialogButton = (page: Page, name: string) =>
  page.getByRole("dialog").getByRole("button", { name, exact: true })

const leaveGroup = (page: Page, group: string) =>
  page
    .getByRole("listitem")
    .filter({ hasText: `Through ${group}` })
    .getByRole("button", { name: "Leave group" })

/** Every write the page sends from here on. */
function writesOf(page: Page) {
  const writes: { path: string; body: unknown }[] = []
  page.on("request", (request) => {
    if (request.method() === "GET" || request.method() === "OPTIONS") return
    const { pathname } = new URL(request.url())
    writes.push({ path: pathname.replace(/^\/api\/v1/, ""), body: request.postDataJSON() })
  })
  return writes
}

const CASES: Case[] = [
  {
    // The server replaces the whole list of groups with the one it is sent.
    name: "leaving a group does not put an account back into one it was taken out of",
    mock: (page) => mockSystemUsers(page),
    path: "/system-users/user/ion",
    drawn: (page) => page.getByRole("button", { name: "Leave group" }).last(),
    read: "/system-users/ion",
    change: (user) => {
      user.groups = user.groups.filter((group: string) => group !== "sudo")
    },
    press: (page) => leaveGroup(page, "docker").click(),
    confirm: (page) => dialogButton(page, "Leave group").click(),
    sent: { path: "/system-users/ion", body: { groups: ["adm"] } },
  },
  {
    name: "a forward that is switched off keeps the target it was given since",
    mock: (page) => mockNetwork(page, [], { overrides }),
    path: "/network/gateway",
    drawn: (page) => page.getByRole("switch", { name: ":8080 → 10.0.4.5:80 in force" }),
    read: "/network/gateway",
    change: (gateway) => {
      gateway.forwards[0].target = "10.0.9.9"
    },
    press: (page) => page.getByRole("switch", { name: ":8080 → 10.0.4.5:80 in force" }).click(),
    confirm: (page) => dialogButton(page, "Switch off").click(),
    sent: {
      path: "/network/gateway/forwards/1",
      body: expect.objectContaining({ target: "10.0.9.9", enabled: false }),
    },
  },
  {
    // Nothing is asked before this one: it is sent as it is pressed.
    name: "a blocklist that is switched on keeps the addresses it was given since",
    mock: (page) => mockNetwork(page, [], { overrides }),
    path: "/network/protection",
    drawn: (page) => page.getByRole("switch", { name: "Scanners I found in force" }),
    read: "/network/protection",
    change: (protection) => {
      protection.blocklists.find(({ id }: { id: number }) => id === 4).entries = ["192.0.2.77"]
    },
    press: (page) => page.getByRole("switch", { name: "Scanners I found in force" }).click(),
    sent: {
      path: "/network/protection/blocklists/4",
      body: expect.objectContaining({ entries: ["192.0.2.77"], enabled: true }),
    },
  },
  {
    name: "an alert that is paused keeps the line it was given since",
    mock: async (page) => {
      await mockHost(page)
      await page.route("**/api/v1/system/alerts", (route) =>
        json(route, { ...alerts, rules: [rule] }),
      )
    },
    path: "/metrics/alerts",
    drawn: (page) => page.getByRole("button", { name: /^Actions for Disk filling up/ }),
    read: "/system/alerts",
    change: ({ rules }) => {
      rules[0].params.threshold = 95
    },
    press: async (page) => {
      await page.getByRole("button", { name: /^Actions for Disk filling up/ }).click()
      await page.getByRole("menuitem", { name: "Pause" }).click()
    },
    confirm: (page) => dialogButton(page, "Pause alert").click(),
    sent: {
      path: "/system/alerts/rules/3",
      body: expect.objectContaining({ params: { threshold: 95 }, enabled: false }),
    },
  },
  {
    // Both terms are saved together, and one of them was typed here.
    name: "how long runs are kept is saved with the number of runs set since",
    mock: (page) => mockRuns(page),
    path: "/network/runs",
    drawn: (page) => page.getByRole("button", { name: "Saved run actions", exact: true }),
    read: "/network/diagnostics/policy",
    change: (policy) => {
      policy.maxRuns = 20
    },
    press: async (page) => {
      await page.getByRole("button", { name: "Saved run actions", exact: true }).click()
      await page.getByRole("menuitem", { name: "Retention policy", exact: true }).click()
      await page.getByRole("textbox", { name: "Retention hours" }).fill("24")
      // Typed into, put back and left: nothing of it is meant to be saved.
      const runs = page.getByRole("textbox", { name: "Finished runs to retain" })
      const held = await runs.inputValue()
      await runs.fill("50")
      await runs.fill(held)
      await runs.blur()
    },
    confirm: async (page) => {
      await slowly(page.getByRole("textbox", { name: "Finished runs to retain" })).toHaveValue("20")
      await dialogButton(page, "Save retention").click()
      await page
        .getByRole("dialog", { name: "Change diagnostic retention" })
        .getByRole("button", { name: "Save retention", exact: true })
        .click()
    },
    sent: { path: "/network/diagnostics/policy", body: { maxRuns: 20, maxAgeHours: 24 } },
  },
  {
    name: "how long sockets are kept is saved with the interval set since",
    mock: (page) => mockNetwork(page, [], { overrides: { "/network/flows/": flowReport } }),
    path: "/network/flows",
    // The menu is present during loading. Leave only once there is a report to remember.
    drawn: (page) => page.getByRole("button", { name: "Start recording" }),
    read: "/network/flows/",
    change: ({ settings }) => {
      settings.intervalSeconds = 300
    },
    press: async (page) => {
      await page.getByRole("button", { name: "More recorder actions" }).click()
      await page.getByRole("menuitem", { name: "Sample interval and retention" }).click()
      await page.getByLabel("Retention (days)").fill("1")
      // Typed into, put back and left: nothing of it is meant to be saved.
      const interval = page.getByLabel("Sample interval (seconds)")
      await interval.fill("45")
      await interval.fill("30")
      await interval.blur()
    },
    confirm: async (page) => {
      // What was typed is still there, beside what was set since.
      await slowly(page.getByLabel("Sample interval (seconds)")).toHaveValue("300")
      await expect(page.getByLabel("Retention (days)")).toHaveValue("1")
      await dialogButton(page, "Review recording policy").click()
      await dialogButton(page, "Save policy").click()
    },
    sent: { path: "/network/flows/policy", body: { intervalSeconds: 300, retentionDays: 1 } },
  },
]

const alerts = {
  intervalSeconds: 60,
  metrics: true,
  lastPass: iso(now),
  subjects: [],
  history: [],
}

for (const { name, mock, path, drawn, read, change, press, confirm, sent } of CASES) {
  test(name, async ({ page }) => {
    await mock(page)
    const writes = writesOf(page)
    await page.goto(path)
    await slowly(drawn(page)).toBeVisible()
    const answer = await leaveAndChange(page, read, change)
    await open(page, path)
    await slowly(drawn(page)).toBeVisible()
    await press(page)
    answer()
    await confirm?.(page)
    await slowly.poll(() => writes.filter((write) => write.path === sent.path)).toEqual([sent])
  })
}

/**
 * Two changes to one thing, the second made before the page has read what the first one did. Both
 * send the whole of it, so the second must be built on the first: what the page has in hand by then
 * is from before this very tab wrote.
 */
const PAIRS: {
  name: string
  mock: (page: Page) => Promise<unknown>
  path: string
  /** What both are built on, and what a write does to it on the server. */
  read: string
  keep: (kept: Answer, body: Answer) => void
  drawn: (page: Page) => ReturnType<Page["locator"]>
  first: (page: Page) => Promise<void>
  second: (page: Page) => Promise<void>
  write: string
  sent: unknown[]
}[] = [
  {
    name: "an account leaves two groups and is back in neither",
    mock: (page) => mockSystemUsers(page),
    path: "/system-users/user/ion",
    read: "/system-users/ion",
    keep: (user, { groups }) => {
      user.groups = ["ion", ...groups]
    },
    drawn: (page) => leaveGroup(page, "sudo"),
    first: async (page) => {
      await leaveGroup(page, "sudo").click()
      await dialogButton(page, "Leave group").click()
    },
    second: async (page) => {
      await leaveGroup(page, "docker").click()
      await dialogButton(page, "Leave group").click()
    },
    write: "/system-users/ion",
    sent: [{ groups: ["docker", "adm"] }, { groups: ["adm"] }],
  },
  {
    name: "a forward that is given another target and switched off keeps the new target",
    mock: async (page) => {
      await mockNetwork(page, [], { overrides })
      await page.route("**/api/v1/network/gateway/preview", (route) =>
        json(route, { valid: true, impacts: [], flows: [] }),
      )
    },
    path: "/network/gateway",
    read: "/network/gateway",
    keep: ({ forwards }, body) => Object.assign(forwards[0], body),
    drawn: (page) => page.getByRole("switch", { name: ":8080 → 10.0.4.5:80 in force" }),
    first: async (page) => {
      await page.getByRole("button", { name: "Edit :8080 → 10.0.4.5:80" }).click()
      await page.getByRole("dialog").getByLabel("Target address").fill("10.0.9.9")
      await dialogButton(page, "Save forward").click()
    },
    second: async (page) => {
      await page.getByRole("switch", { name: ":8080 → 10.0.4.5:80 in force" }).click()
      await dialogButton(page, "Switch off").click()
    },
    write: "/network/gateway/forwards/1",
    sent: [
      expect.objectContaining({ target: "10.0.9.9" }),
      expect.objectContaining({ target: "10.0.9.9", enabled: false }),
    ],
  },
  {
    name: "two folders starred one after the other are both starred",
    mock: (page) => mockFiles(page),
    path: "/files",
    read: "/files/places",
    keep: (places, { bookmarks }) => {
      places.bookmarks = bookmarks
    },
    drawn: (page) => page.locator(`tr[data-entry-path='${home}/site']`),
    first: async (page) => {
      await page.locator(`tr[data-entry-path='${home}/site']`).click({ button: "right" })
      await page.getByRole("menuitem", { name: "Star folder" }).click()
    },
    second: (page) => page.getByRole("button", { name: "Star this folder" }).click(),
    write: "/files/bookmarks",
    sent: [
      ["photos", "site"],
      ["photos", "site", "operator"],
    ].map((names) => ({
      bookmarks: names.map((name) => expect.objectContaining({ name })),
    })),
  },
]

for (const { name, mock, path, read, keep, drawn, first, second, write, sent } of PAIRS) {
  test(name, async ({ page }) => {
    await mock(page)
    await page.goto(path)
    await slowly(drawn(page)).toBeVisible()
    const kept = await page.evaluate(
      (url) => fetch(url).then((res) => res.json()),
      `/api/v1${read}`,
    )

    // From the first write on, the server takes its time to say what it did.
    const writes = writesOf(page)
    const sentTo = () => writes.filter((one) => one.path === write).map(({ body }) => body)
    let answer = () => {}
    const held = new Promise<void>((done) => (answer = done))
    await page.route(
      ({ pathname }) => pathname === `/api/v1${read}` || pathname === `/api/v1${write}`,
      async (route) => {
        if (route.request().method() !== "GET") {
          keep(kept, route.request().postDataJSON())
          return json(route, {})
        }
        if (sentTo().length > 0) await held
        await json(route, kept)
      },
    )
    await first(page)
    await slowly.poll(sentTo).toHaveLength(1)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await second(page)
    // It waits for the read after the first one.
    await page.waitForTimeout(300)
    expect(sentTo()).toHaveLength(1)
    answer()
    await slowly.poll(sentTo).toEqual(sent)
  })
}

test("a section shown again here leaves hidden what another machine has hidden since", async ({
  page,
}) => {
  const { account, saved } = await mockOnboarding(page, {
    needsOnboarding: false,
    hiddenSections: ["network", "proxy"],
  })
  await page.goto("/proxy/sites")
  const note = page.locator("[data-slot=hidden-section-note]")
  await slowly(note).toBeVisible()
  // The session this tab read says nothing of it.
  account.hiddenSections = ["backups", "network", "proxy"]
  await note.getByRole("button", { name: "Show it" }).click()
  await slowly(note).toHaveCount(0)
  expect(saved.map((sections) => [...sections].sort())).toEqual([["backups", "network"]])
})

test("a service's limits start from what is set now, and not from what the page remembers", async ({
  page,
}) => {
  const mocks = await mockServices(page)
  const path = "/processes/services/nginx.service?tab=control"
  // By its element: a form that holds still has no role to be found by.
  const limits = page.locator('form[aria-label="Resource limits"]')
  await page.goto(path)
  await slowly(limits.getByLabel("Memory")).toHaveValue("")

  const answer = await leaveAndChange(
    page,
    "/systemd/nginx.service",
    ({ properties }) => {
      properties.MemoryMax = String(256 * 1024 * 1024)
    },
    "/processes/services",
  )
  await open(page, path)
  await slowly(limits).toBeVisible()
  // Nothing can be typed into a form that is about to be filled again.
  await expect(limits.getByLabel("Memory")).not.toBeFocused()
  await limits.getByLabel("Memory").evaluate((field: HTMLElement) => field.focus())
  await expect(limits.getByLabel("Memory")).not.toBeFocused()
  answer()
  await slowly(limits.getByLabel("Memory")).toHaveValue(/^256/)
  await limits.getByLabel("Processor, % of a core").fill("150")
  await limits.getByRole("button", { name: "Set limits" }).click()
  await expect
    .poll(() => mocks.bodies["nginx.service/limits"])
    .toEqual({ persistent: true, cpuQuota: "150%" })
})

// What opens over the page is filled from what the server has now, and waits for it.
const EDITORS: {
  name: string
  mock: (page: Page) => Promise<unknown>
  path: string
  read: string
  change: (answer: Answer) => void
  /** What it is opened from, and what that leads to when it is not the control itself. */
  control: (page: Page) => ReturnType<Page["locator"]>
  item?: string
  dialog: string | RegExp
  field: string | RegExp
  value: string
}[] = [
  {
    name: "a container's Limits",
    mock: (page) => mockContainerPage(page),
    path: `/docker/containers/${N8N}?tab=usage`,
    read: `/docker/containers/${N8N}`,
    change: (detail) => {
      detail.memoryLimit = 512 * 1024 * 1024
    },
    control: (page) => page.getByRole("button", { name: "Change limits" }),
    dialog: "Limits",
    field: /Memory in MiB/,
    value: "512",
  },
  {
    name: "a DNS engine's connection",
    mock: (page) => mockDNSServicePage(page),
    path: "/network/dns/services/dns-fixture",
    read: "/network/dns/services/dns-fixture",
    change: ({ connection }) => {
      connection.name = "Named by somebody else"
      connection.generation += 1
    },
    control: (page) => page.getByRole("button", { name: "Engine actions", exact: true }),
    item: "Update connection",
    dialog: /^Update /,
    field: "Connection name",
    value: "Named by somebody else",
  },
]

for (const { name, mock, path, read, change, control, item, dialog, field, value } of EDITORS) {
  test(`${name} opens on what it is now, and not over anything else`, async ({ page }) => {
    await mock(page)
    const press = async () => {
      await control(page).click()
      if (item) await page.getByRole("menuitem", { name: item, exact: true }).click()
    }
    const opened = page.getByRole("dialog", { name: dialog })
    await page.goto(path)
    await slowly(control(page)).toBeVisible()
    const answer = await leaveAndChange(page, read, change)
    await open(page, path)
    await slowly(control(page)).toBeVisible()
    await press()
    // It has nothing to open on until the server has answered, and the control says it was pressed.
    await expect(control(page)).toHaveAttribute("aria-busy", "true")
    await page.waitForTimeout(300)
    await expect(opened).toHaveCount(0)

    // Somebody who has gone on to something else by then is left alone with it.
    await page.keyboard.press("Control+k")
    const palette = page.getByRole("dialog", { name: "Command palette" })
    await expect(palette).toBeVisible()
    answer()
    // By its mark: the page behind the palette has no roles to be found by.
    await slowly(page.locator("[data-opening]")).toHaveCount(0)
    await page.waitForTimeout(300)
    await expect(opened).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(palette).toHaveCount(0)

    await press()
    await slowly(opened.getByLabel(field)).toHaveValue(value)
  })
}

test("a user's rule is not given back a right that somebody has taken from it", async ({
  page,
}) => {
  const server = await mockOperate(page)
  const path = "/databases/4/access/worker?tab=settings"
  // By its element: a form that holds still has no role to be found by.
  const commands = page.locator('form[aria-label="The user\'s rule"]').getByLabel("Commands")
  await page.goto(path)
  await slowly(commands).toHaveValue("+@read\n+@write")
  const answer = await leaveAndChange(page, "/databases/4/redis/acl", ({ users }) => {
    users[1].commands = ["-@all", "+@read"]
  })
  await open(page, path)
  await slowly(commands).toBeVisible()
  await commands.evaluate((field: HTMLElement) => field.focus())
  await expect(commands).not.toBeFocused()
  answer()
  await slowly(commands).toHaveValue("+@read")
  await commands.fill("+@read\n+@hash")
  await page
    .getByRole("region", { name: "Save changes" })
    .getByRole("button", { name: "Save" })
    .click()
  await expect
    .poll(() => server.sent.find((one) => one.request === "PUT 4/redis/acl/worker")?.body)
    .toEqual({ commands: ["+@read", "+@hash"] })
})

// Opened from another view, while the page still stands on what it remembers.
const SETTINGS: {
  name: string
  mock: (page: Page) => Promise<unknown>
  path: string
  read: string
  change: (answer: Answer) => void
  field: (page: Page) => ReturnType<Page["getByLabel"]>
  /** Whether the form is there to be looked at while it waits, or a placeholder in its stead. */
  drawn: boolean
}[] = [
  {
    name: "a repository's settings",
    mock: (page) => mockGitHubRepo(page),
    path: "/github/northwind/api?account=1",
    read: "/github/connections/1/repos/northwind/api",
    change: (repository) => {
      repository.description = "Said by somebody else"
    },
    field: (page) => page.locator("[data-slot=settings-column]").getByLabel("Description"),
    drawn: true,
  },
  {
    name: "a system account's settings",
    mock: (page) => mockSystemUsers(page),
    path: "/system-users/user/ion",
    read: "/system-users/ion",
    change: (user) => {
      user.comment = "Said by somebody else"
    },
    field: (page) => page.getByLabel("Full name"),
    drawn: false,
  },
]

for (const { name, mock, path, read, change, field, drawn } of SETTINGS) {
  test(`${name} start from what is set now, opened from another view`, async ({ page }) => {
    await mock(page)
    await page.setViewportSize({ width: 1720, height: 900 })
    const settings = page.getByRole("tab", { name: /^Settings/ })
    await page.goto(path)
    await slowly(settings).toBeVisible()

    const answer = await leaveAndChange(page, read, change)
    await open(page, path)
    await slowly(settings).toBeVisible()
    await settings.click()
    await expect(settings).toHaveAttribute("aria-selected", "true")
    // What was typed into it now would be of the values from before, or gone with the answer.
    const typed = field(page)
    await page.waitForTimeout(300)
    if (drawn) {
      await typed.evaluate((element: HTMLElement) => element.focus())
      await expect(typed).not.toBeFocused()
    } else {
      await expect(typed).toHaveCount(0)
    }
    answer()
    await slowly(typed).toHaveValue("Said by somebody else")
    await typed.fill("Typed here")
    await expect(typed).toHaveValue("Typed here")
  })
}

test("a form inside another that waits keeps what is typed into it", async ({ page }) => {
  await mockNetwork(page)
  const path = "/network/interfaces/vlan30?tab=settings"
  // Filled from the bridge the device is a port of, inside the settings filled from the device. By
  // its element: a form that holds still has no role to be found by.
  const native = page.locator("#vlan30-native")
  await page.goto(path)
  await slowly(native).toBeVisible()
  // The bridge answers at once, and the list of devices round it does not.
  const answer = await leaveAndChange(page, "/network/links", () => {})
  await open(page, path)
  await slowly(native).toBeVisible()
  await page.waitForTimeout(300)
  await native.evaluate((field: HTMLElement) => field.focus())
  await expect(native).not.toBeFocused()
  answer()
  await expect(async () => {
    await native.focus()
    await expect(native).toBeFocused({ timeout: 250 })
  }).toPass({ timeout: 25_000 })
  await native.fill("41")
  await page.waitForTimeout(300)
  await expect(native).toHaveValue("41")
  await expect(native).toBeFocused()
})
