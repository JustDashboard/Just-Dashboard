import { doubleNetworkText } from "./network-reflow"
import { expect, test } from "@playwright/test"
import { admin, json, loaded, mockNetwork, type Mutation } from "./network-fixture"
import type { DriftReport } from "../../src/lib/network/drift"

const resource = "/etc/just-dashboard/network/links.batch"
const observation = {
  id: `render:${resource}`,
  domain: "render",
  resource,
  status: "drift" as const,
  coverage: "configuration",
  owned: true,
  repairable: true,
  reason: "The owned file differs from the saved configuration.",
  expected: { sha256: "expected-render" },
  observed: { sha256: "changed-render" },
}
const report: DriftReport = {
  checkedAt: "2026-10-08T12:00:00Z",
  finishedAt: "2026-10-08T12:00:01Z",
  status: "drift",
  consistent: true,
  savedGeneration: "saved-generation",
  canonicalGeneration: "canonical-generation",
  spec: {
    ...observation,
    id: "spec",
    domain: "spec",
    resource: "spec.json",
    status: "matching",
    reason: "Saved configuration matches its canonical generation.",
    expected: { generation: "canonical" },
    observed: { generation: "canonical" },
    repairable: false,
  },
  journal: {
    ...observation,
    id: "journal",
    domain: "journal",
    resource: "change.json",
    status: "not_required",
    reason: "No configuration change is pending.",
    expected: undefined,
    observed: undefined,
    repairable: false,
  },
  files: [observation],
  runtime: [],
  blocklists: [],
  boot: {
    status: "missing",
    unit: "just-dashboard-network.service",
    owned: true,
    repairable: true,
    reason: "The unit is not loaded.",
    execution: {
      status: "unrecorded",
      source: "systemd",
      scope: "current boot, last activation",
      bootTrigger: "unknown",
      reason: "No measured activation is available.",
      commands: [],
    },
  },
  repairPlan: {
    generation: "saved-generation",
    createdAt: "2026-10-08T12:00:01Z",
    status: "review_required",
    executable: false,
    blockers: [],
    excluded: [],
    preconditions: ["Saved generation must still match."],
    items: [
      {
        id: `repair:${observation.id}`,
        observationId: observation.id,
        domain: "render",
        resource,
        action: "regenerate_owned_file",
        reason: observation.reason,
        preconditions: ["Refuse foreign replacements."],
      },
    ],
  },
}

const executableReport: DriftReport = {
  ...report,
  repairPlan: {
    ...report.repairPlan,
    executable: true,
    items: [
      {
        ...report.repairPlan.items[0],
        executable: true,
        reviewToken: "reviewed-token",
        effect: "boot_files",
        before: "# Generated owned render\n# old boot input\n",
        after: "# Generated owned render\n# reviewed boot input\n",
      },
    ],
  },
}

test("drift reports observed evidence and does not offer execution for an advisory plan", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockNetwork(page, mutations, { overrides: { "/network/drift": report } })
  await page.goto("/network/drift")
  await loaded(page)
  await expect(page.getByRole("heading", { name: "Network drift", exact: true })).toBeVisible()
  // The caveat is the note beside the boot unit's state, not a framed notice.
  await page.getByRole("button", { name: "What an activation does not establish" }).focus()
  await expect(page.getByRole("tooltip")).toContainText("Reboot attribution is unknown")
  await page.keyboard.press("Escape")
  await page.getByRole("checkbox", { name: `Select repair for ${resource}` }).check()
  await page.getByRole("button", { name: "Review selected (1)" }).click()
  await expect(page.getByRole("dialog")).toContainText("No changes will be applied")
  await expect(page.getByRole("button", { name: /^Apply/ })).toHaveCount(0)
  expect(mutations).toEqual([])
})

test("a changed render invalidates reviewed evidence even with the same saved generation", async ({
  page,
}) => {
  await mockNetwork(page, [], { overrides: { "/network/drift": report } })
  await page.goto("/network/drift")
  const checkbox = page.getByRole("checkbox", { name: `Select repair for ${resource}` })
  await checkbox.check()
  await page.getByRole("button", { name: "Review selected (1)" }).click()
  await page.route("**/api/v1/network/drift", (route) =>
    json(route, {
      ...report,
      files: [{ ...observation, expected: { sha256: "new-cache-render" } }],
    }),
  )
  await page.getByRole("button", { name: "Close review" }).click()
  await page.getByRole("button", { name: "Inspect again" }).click()
  await expect(checkbox).not.toBeChecked()
  await expect(page.getByRole("button", { name: "Review selected (0)" })).toBeDisabled()
})

test("a failed refresh retains dated evidence and blocks repair review", async ({ page }) => {
  await mockNetwork(page, [], { overrides: { "/network/drift": report } })
  await page.goto("/network/drift")
  await page.getByRole("checkbox", { name: `Select repair for ${resource}` }).check()
  await page.route("**/api/v1/network/drift", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { message: "Inspection unavailable" } }),
    }),
  )
  await page.getByRole("button", { name: "Inspect again" }).click()
  await expect(page.getByText("Last known evidence", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Review selected (1)" })).toBeDisabled()
  await expect(page.getByRole("checkbox", { name: `Select repair for ${resource}` })).toBeDisabled()
  await expect(page.locator("time").first()).toHaveAttribute("datetime", report.checkedAt)
  await expect(page.getByRole("button", { name: "Refresh", exact: true })).toBeVisible()
})

test("an administrator reviews exact changes with pending confirmation when the global preference is off", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockNetwork(page, mutations, {
    overrides: {
      "/network/drift": executableReport,
      "/network/changes/current": { available: true, owned: true, change: null },
    },
  })
  await page.route("**/api/v1/network/drift/repairs", async (route) => {
    const request = route.request()
    expect(request.headers()["x-jd-network-apply"]).toBe("pending")
    mutations.push({
      method: request.method(),
      path: "/network/drift/repairs",
      body: request.postDataJSON(),
    })
    return json(route, {
      phase: "awaiting_confirmation",
      watchdog: "armed",
      persistence: "written",
      runtime: "not_applied",
      boot: "not_verified",
    })
  })
  // The preference is one row on the Network overview; turned off there, it
  // stays off on the page that makes the change.
  await page.goto("/network")
  const confirmationPreference = page.getByRole("switch", {
    name: "Require network reconnection confirmation",
  })
  await expect(confirmationPreference).toBeChecked()
  await confirmationPreference.uncheck()
  await expect(confirmationPreference).not.toBeChecked()
  await page
    .getByRole("navigation", { name: "Sidebar" })
    .getByRole("link", { name: "Drift", exact: true })
    .click()
  await page.getByRole("checkbox", { name: `Select repair for ${resource}` }).check()
  await page.getByRole("button", { name: "Review selected (1)" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("old boot input")
  await expect(dialog).toContainText("reviewed boot input")
  await dialog.getByRole("button", { name: "Apply selected repairs" }).click()
  await expect(dialog).toHaveCount(0)
  expect(mutations).toEqual([
    {
      method: "POST",
      path: "/network/drift/repairs",
      body: {
        generation: executableReport.savedGeneration,
        selections: [
          { id: executableReport.repairPlan.items[0].id, reviewToken: "reviewed-token" },
        ],
      },
    },
  ])
})

test("a fresh preflight detects shifted review evidence before any repair request", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockNetwork(page, mutations, { overrides: { "/network/drift": executableReport } })
  await page.goto("/network/drift")
  await page.getByRole("checkbox", { name: `Select repair for ${resource}` }).check()
  await page.getByRole("button", { name: "Review selected (1)" }).click()
  await page.route("**/api/v1/network/drift", (route) =>
    json(route, {
      ...executableReport,
      files: [
        { ...observation, observed: { sha256: "foreign-replacement", identity: "new-inode" } },
      ],
    }),
  )
  await page.getByRole("button", { name: "Apply selected repairs" }).click()
  await expect(page.getByRole("dialog")).toContainText("No repair request was sent.")
  expect(mutations).toEqual([])
})

test("read-only accounts can inspect executable proposals without an apply control", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockNetwork(page, mutations, {
    session: { ...admin, capabilities: ["read"], user: { ...admin.user, role: "readonly" } },
    overrides: { "/network/drift": executableReport },
  })
  await page.goto("/network/drift")
  await page.getByRole("checkbox", { name: `Select repair for ${resource}` }).check()
  await page.getByRole("button", { name: "Review selected (1)" }).click()
  await expect(page.getByRole("dialog")).toContainText("No changes will be applied")
  await expect(page.getByRole("button", { name: "Apply selected repairs" })).toHaveCount(0)
  expect(mutations).toEqual([])
})

const host: DriftReport = {
  ...report,
  boot: { ...report.boot, status: "matching", reason: undefined },
  runtime: [
    {
      ...observation,
      id: "route:3",
      domain: "route",
      resource: "3",
      status: "missing",
      reason: "The saved managed route is absent.",
      expected: { family: "inet", destination: "10.30.0.0/24", table: "100" },
      observed: undefined,
    },
    {
      ...observation,
      id: "admission:inet/DOCKER-USER",
      domain: "admission",
      resource: "inet/DOCKER-USER",
      status: "conflict",
      owned: false,
      reason: "A rule this dashboard does not own occupies the owned comment.",
      expected: { position: "1" },
      observed: { position: "3", tool: "iptables" },
    },
    {
      ...observation,
      id: "sysctl:net.ipv4.ip_forward",
      domain: "sysctl",
      resource: "net.ipv4.ip_forward",
      status: "matching",
      reason: undefined,
      expected: { value: "1" },
      observed: { value: "1" },
    },
  ],
  blocklists: [
    {
      id: 1,
      name: "Spamhaus DROP",
      enabled: true,
      enforcement: "verified",
      renderedGeneration: "drop",
      cache: { status: "ready", count: 1043, generation: "drop" },
      runtime: { status: "present", count: 1043, generation: "drop" },
    },
  ],
}

test("the managed host's verdict and scope picker narrow the comparisons", async ({ page }) => {
  await mockNetwork(page, [], { overrides: { "/network/drift": host } })
  await page.goto("/network/drift")
  await loaded(page)
  await expect(page.locator("[data-slot='stat-tile']")).toHaveCount(0)
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("Managed network")
  await expect(identity.locator("time")).toHaveAttribute("datetime", host.checkedAt)
  // A changed file, a missing route and a foreign rule: red, because one is someone else's.
  const verdict = identity.getByRole("button", { name: "3 differences" })
  await expect(verdict).toBeVisible()

  // Each thing compared is drawn as what reads it.
  const table = page.getByRole("region", { name: "Comparisons" })
  const count = table.locator("[data-slot=panel-count]")
  const comparisons = table.locator("tbody tr, ul[aria-label=Comparisons] li")
  const spec = comparisons.filter({ hasText: "spec.json" })
  const journal = comparisons.filter({ hasText: "change.json" })
  await expect(spec).toContainText("Saved configuration matches its canonical generation.")
  await expect(journal).toContainText("No configuration change is pending.")
  for (const row of [spec, journal]) await expect(row).not.toContainText("changed-render")
  await expect(table.getByRole("button", { name: /^All\s*9$/ })).toBeVisible()
  await expect(count).toHaveCount(0)
  for (const logo of ["netfilter.webp", "linux.svg", "spamhaus.svg", "systemd.svg"]) {
    await expect(page.locator(`img[src='/logos/${logo}']`).first()).toBeAttached()
  }
  // A route is named by where it goes, and the worst row leads.
  await expect(page.getByText("10.30.0.0/24", { exact: true }).first()).toBeVisible()
  const firstRow = page
    .locator("[aria-label='Comparisons'] tbody tr, ul[aria-label='Comparisons'] li")
    .first()
  await expect(firstRow).toContainText("DOCKER-USER")
  await expect(firstRow).toContainText("Ownership conflict")

  await verdict.click()
  await expect(verdict).toHaveAttribute("aria-pressed", "true")
  await expect(count).toHaveText("3 of 9")
  await expect(table.getByText("net.ipv4.ip_forward", { exact: true })).toHaveCount(0)
  await expect(table.getByText("links.batch", { exact: true })).toBeVisible()
  await verdict.click()

  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
  const scope = table.getByRole("combobox", { name: "Comparison scope" })
  await scope.click()
  await page.getByRole("option", { name: /^Kernel objects\s*3$/ }).click()
  await expect(table.getByText("net.ipv4.ip_forward", { exact: true })).toBeVisible()
  await expect(table.getByText("links.batch", { exact: true })).toHaveCount(0)
  await scope.click()
  await page.getByRole("option", { name: "All scopes" }).click()
  await expect(table.getByText("links.batch", { exact: true })).toBeVisible()
  await expect(count).toHaveCount(0)
})

test("a second inspection lists what moved since the page opened", async ({ page }) => {
  await mockNetwork(page, [], { overrides: { "/network/drift": host } })
  await page.goto("/network/drift")
  await loaded(page)
  const since = page.getByRole("region", { name: "Since this page opened" })
  await expect(since).toContainText("1 inspection")
  await page.route("**/api/v1/network/drift", (route) =>
    json(route, {
      ...host,
      checkedAt: "2026-10-08T12:00:30Z",
      files: [
        {
          ...observation,
          status: "matching",
          repairable: false,
          reason: undefined,
          observed: observation.expected,
        },
      ],
    }),
  )
  await page.getByRole("button", { name: "Inspect again" }).click()
  await expect(since).toContainText("2 inspections")
  const moved = since.getByRole("list", { name: "What moved" })
  await expect(moved).toContainText("links.batch")
  await expect(moved).toContainText("Changed")
  await expect(moved).toContainText("Matches")
})

test.describe("mobile evidence", () => {
  test.use({ viewport: { width: 390, height: 844 } })
  test("the first conflict and every comparison scope are within reach before history", async ({
    page,
  }) => {
    await mockNetwork(page, [], { overrides: { "/network/drift": host } })
    await page.goto("/network/drift")
    await loaded(page)
    const table = page.getByRole("region", { name: "Comparisons" })
    const rows = table.getByRole("listitem")
    await expect(rows.first().getByText("Ownership conflict")).toBeInViewport()
    const scope = table.getByRole("combobox", { name: "Comparison scope" })
    await expect(scope).toBeInViewport()
    await scope.click()
    const blocklists = page.getByRole("option", { name: /^Blocklists\s*1$/ })
    await expect(blocklists).toBeInViewport({ ratio: 1 })
    await blocklists.click()
    await expect(rows).toHaveCount(1)
    await expect(rows.first()).toContainText("Spamhaus DROP")
  })

  test("long resource identities stay readable without horizontal overflow", async ({ page }) => {
    const mutations: Mutation[] = []
    await mockNetwork(page, mutations, { overrides: { "/network/drift": executableReport } })
    await page.goto("/network/drift")
    await loaded(page)
    await expect(page.getByText(resource, { exact: true }).first()).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    if (process.env.JD_NETWORK_SHOTS) {
      await page.screenshot({
        path: `${process.env.JD_NETWORK_SHOTS}/drift-390.png`,
        fullPage: true,
      })
    }
    await page.getByRole("checkbox", { name: `Select repair for ${resource}` }).check()
    await page.getByRole("button", { name: "Review selected (1)" }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("old boot input")
    await expect(dialog).toContainText("reviewed boot input")
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    expect(mutations).toEqual([])
    if (process.env.JD_NETWORK_SHOTS) {
      await page.screenshot({ path: `${process.env.JD_NETWORK_SHOTS}/drift-review-390.png` })
    }
  })
})

test("comparison subjects keep their evidence at twice the text size", async ({ page }) => {
  await mockNetwork(page, [], { overrides: { "/network/drift": host } })
  await page.goto("/network/drift")
  await loaded(page)
  await doubleNetworkText(page)
  const list = page.getByRole("list", { name: "Comparisons" })
  const comparison = list.getByRole("listitem").filter({ hasText: "DOCKER-USER" })
  await expect(comparison).toHaveCount(1)
  await expect(comparison).toContainText("iptables")
  const subject = comparison.getByText(/DOCKER-USER/).first()
  await expect
    .poll(() => subject.evaluate((node) => node.getBoundingClientRect().width))
    .toBeGreaterThan(96)
})
