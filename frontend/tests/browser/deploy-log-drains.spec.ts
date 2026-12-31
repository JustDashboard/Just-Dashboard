import { expect, test, type Page } from "@playwright/test"
import { json, mockProject, now } from "./deploy-fixture"

/**
 * The Log drains page (`/deploy/drains`): where deployments' output and
 * requests are copied to. Each test stubs `/deploy/log-drains` itself.
 */

const failing = {
  id: 4,
  name: "Grafana Cloud",
  kind: "otlp",
  endpoint: "https://otlp-gateway.example.test/otlp",
  enabled: true,
  streams: ["output", "requests"],
  projects: [],
  headerNames: ["Authorization"],
  createdAt: now,
  updatedAt: now,
  status: {
    shipped: 1240,
    dropped: 0,
    batches: 31,
    lastSuccessAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    lastErrorAt: new Date(Date.now() - 60_000).toISOString(),
    lastError: "the destination refused the credentials (401): invalid token",
    queued: 86,
  },
}

const healthy = {
  ...failing,
  id: 5,
  name: "Local Loki",
  kind: "loki",
  endpoint: "http://127.0.0.1:3100",
  streams: ["requests"],
  projects: [7],
  headerNames: [],
  status: {
    shipped: 52,
    dropped: 0,
    batches: 4,
    lastSuccessAt: new Date(Date.now() - 5000).toISOString(),
    queued: 0,
  },
}

async function withDrains(page: Page, drains: unknown[]) {
  await mockProject(page)
  const writes: { method: string; url: string; body: unknown }[] = []
  await page.route("**/api/v1/deploy/log-drains**", async (route) => {
    const request = route.request()
    if (request.method() === "GET") return json(route, drains)
    writes.push({ method: request.method(), url: request.url(), body: request.postDataJSON() })
    if (request.url().endsWith("/test")) return json(route, { ok: true })
    return json(route, drains[0] ?? {})
  })
  return writes
}

test("an empty page offers the three formats, and a drain is added with its sealed header", async ({
  page,
}) => {
  const writes = await withDrains(page, [])
  await page.goto("/deploy/drains")
  await expect(page.getByRole("heading", { name: "Log drains", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Add OpenTelemetry" }).click()

  const sheet = page.getByRole("dialog", { name: "Add drain" })
  const save = sheet.getByRole("button", { name: "Add drain" })
  await expect(save).toBeDisabled()
  await sheet.getByLabel("Name", { exact: true }).fill("Grafana Cloud")
  await sheet.getByLabel("Endpoint", { exact: true }).fill("https://otlp-gateway.example.test/otlp")
  await sheet.getByRole("button", { name: "Add header" }).click()
  await expect(sheet.getByLabel("Header 1 name")).toHaveValue("Authorization")
  await sheet.getByLabel("Header 1 value").fill("Basic fixture-header-secret")
  await save.click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0].body).toEqual({
    name: "Grafana Cloud",
    kind: "otlp",
    endpoint: "https://otlp-gateway.example.test/otlp",
    enabled: true,
    streams: ["output", "requests"],
    projects: [],
    headers: [{ name: "Authorization", value: "Basic fixture-header-secret" }],
  })
  const storage = await page.evaluate(() =>
    JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
  )
  expect(storage).not.toContain("fixture-header-secret")
})

test("a first read that fails settles the page on the failure, with Try again", async ({
  page,
}) => {
  // The list said it had failed while the section over it kept loading, and a
  // plain network failure offered no way to ask again, as on Secret stores.
  await mockProject(page)
  let refuse = true
  await page.route("**/api/v1/deploy/log-drains**", (route) =>
    refuse ? route.abort("connectionrefused") : json(route, [healthy]),
  )
  await page.goto("/deploy/drains")
  const failure = page.locator("[data-slot=error-state]")
  await expect(failure).toContainText("Could not read the log drains")
  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)

  refuse = false
  await failure.getByRole("button", { name: "Try again", exact: true }).click()
  const list = page.getByRole("list", { name: "Log drains" })
  await expect(list.locator("[data-slot=choice-row]", { hasText: "Local Loki" })).toBeVisible()
  await expect(failure).toHaveCount(0)
  // No picture over the list, and every project is copied, so nothing is said under it.
  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
  await expect(page.getByTestId("drains-uncopied")).toHaveCount(0)
})

test("the projects no running drain copies are named under the list", async ({ page }) => {
  await withDrains(page, [{ ...healthy, projects: [99] }])
  await page.goto("/deploy/drains")
  await expect(page.getByTestId("drains-uncopied")).toHaveText("Not copied: api-production")
})

test("a failing drain says what the destination answered, and its verbs reach the server", async ({
  page,
}) => {
  const writes = await withDrains(page, [failing, healthy])
  await page.goto("/deploy/drains")
  const list = page.getByRole("list", { name: "Log drains" })
  const cloud = list.locator("[data-slot=choice-row]", { hasText: "Grafana Cloud" })
  // On the row: a dot and a word, and what waits. The destination's own
  // words are a press on that word away.
  await expect(cloud.getByText("Failing 1m")).toBeVisible()
  await expect(cloud.getByText("86 waiting")).toBeVisible()
  await expect(cloud.getByText("output and requests of every project")).toBeVisible()
  await cloud.getByRole("button", { name: /^Failing 1m/ }).click()
  const answer = page.getByText(
    /Failing since .*refused the credentials \(401\): invalid token · 86 records waiting/,
  )
  await expect(answer).toBeVisible()
  await expect(answer).toHaveClass(/text-warning/)
  await expect(page.getByText("Authorization, sealed")).toBeVisible()
  await page.keyboard.press("Escape")
  const loki = list.locator("[data-slot=choice-row]", { hasText: "Local Loki" })
  await expect(loki.getByText("Shipping")).toBeVisible()
  await expect(loki.getByText("52 shipped")).toBeVisible()
  await expect(loki.getByText("requests of api-production")).toBeVisible()
  await loki.getByRole("button", { name: /^Shipping/ }).click()
  await expect(page.getByText(/52 records shipped · last delivery/)).toBeVisible()
  await page.keyboard.press("Escape")
  // The head counts them and says which need a look.
  const head = page.locator("[data-slot=panel-header]").filter({ hasText: "Drains" })
  await expect(head).toContainText("2 drains")
  await expect(head).toContainText("1 failing")

  await cloud.getByRole("button", { name: "Send test" }).click()
  await expect(page.getByText("Grafana Cloud took the test record")).toBeVisible()
  await cloud.getByRole("button", { name: "Actions for Grafana Cloud" }).click()
  await page.getByRole("menuitem", { name: "Pause" }).click()
  await expect
    .poll(() => writes.map((write) => `${write.method} ${new URL(write.url).pathname}`))
    .toEqual(["POST /api/v1/deploy/log-drains/4/test", "PUT /api/v1/deploy/log-drains/4/enabled"])
  expect(writes[1].body).toEqual({ enabled: false })
})

test("a managed drain keeps its controls except Edit, while a namesake stays editable", async ({
  page,
}) => {
  const drains = [
    {
      ...healthy,
      name: "Just Hub",
      kind: "http",
      endpoint: "https://hub.example/api/ingest/v1/logs",
      streams: ["output", "requests"],
      projects: [],
      headerNames: ["Authorization"],
      hubManaged: true,
    },
  ]
  const writes = await withDrains(page, drains)
  await page.goto("/deploy/drains")
  const row = page.locator("[data-slot=choice-row]", { hasText: "Managed by Hub" })
  await expect(row.getByRole("button", { name: "Edit Just Hub" })).toHaveCount(0)
  await row.getByRole("button", { name: "Send test" }).click()
  await expect(page.getByText("Just Hub took the test record")).toBeVisible()
  await row.getByRole("button", { name: "Actions for Just Hub" }).click()
  await expect(page.getByRole("menuitem", { name: "Pause" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Remove drain" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Edit drain" })).toHaveCount(0)
  await page.getByRole("menuitem", { name: "Pause" }).click()
  await expect.poll(() => writes.length).toBe(2)
  expect(writes[1].body).toEqual({ enabled: false })

  drains[0].hubManaged = false
  await page.reload()
  await expect(page.getByRole("button", { name: "Edit Just Hub" })).toBeVisible()
})

test("an edit keeps the sealed headers unless they are replaced, and a header never goes over plain http", async ({
  page,
}) => {
  const writes = await withDrains(page, [failing])
  await page.goto("/deploy/drains")
  await page.getByRole("button", { name: "Edit Grafana Cloud" }).click()
  const sheet = page.getByRole("dialog", { name: "Edit Grafana Cloud" })
  await expect(sheet.getByText("Sends Authorization, sealed.")).toBeVisible()

  // Plain http to another machine with the saved header: refused before it
  // is asked.
  const endpoint = sheet.getByLabel("Endpoint", { exact: true })
  await endpoint.fill("http://collector.lan:4318")
  await expect(sheet.getByText(/this address would send it in the clear/)).toBeVisible()
  await expect(sheet.getByRole("button", { name: "Save drain" })).toBeDisabled()
  await endpoint.fill("https://otlp-gateway.example.test/otlp")

  // Narrow it to one project.
  await sheet.getByRole("switch", { name: "Every project" }).click()
  await sheet.getByRole("switch", { name: /api-production/ }).click()
  await sheet.getByRole("button", { name: "Save drain" }).click()
  await expect.poll(() => writes.length).toBe(1)
  const body = writes[0].body as Record<string, unknown>
  expect(body.headers).toBeUndefined()
  expect(body.projects).toEqual([7])
})

test("plain http without a header is allowed and says the records travel in the clear", async ({
  page,
}) => {
  await withDrains(page, [])
  await page.goto("/deploy/drains")
  await page.getByRole("button", { name: "Add JSON lines over HTTP" }).click()
  const sheet = page.getByRole("dialog", { name: "Add drain" })
  // The formats in the sheet are named cards, and pressing one switches.
  await sheet.getByRole("radio", { name: /^Grafana Loki/ }).click()
  await expect(sheet.getByLabel("Endpoint", { exact: true })).toHaveAttribute(
    "placeholder",
    "http://loki:3100",
  )
  await sheet.getByRole("radio", { name: /^JSON lines over HTTP/ }).click()
  await sheet.getByLabel("Name", { exact: true }).fill("Vector")
  await sheet.getByLabel("Endpoint", { exact: true }).fill("http://10.0.0.5:8080")
  await expect(sheet.getByText(/cross the network unencrypted/)).toBeVisible()
  await expect(sheet.getByRole("button", { name: "Add drain" })).toBeEnabled()
})

test("an OpenTelemetry drain exports traces with a link to open one, and Loki offers no traces", async ({
  page,
}) => {
  const writes = await withDrains(page, [])
  await page.goto("/deploy/drains")
  await page.getByRole("button", { name: "Add OpenTelemetry" }).click()
  const sheet = page.getByRole("dialog", { name: "Add drain" })
  await sheet.getByLabel("Name", { exact: true }).fill("Tempo")
  await sheet.getByLabel("Endpoint", { exact: true }).fill("http://127.0.0.1:4318")
  await sheet.getByRole("switch", { name: "Container output" }).click()
  await sheet.getByRole("switch", { name: "Requests" }).click()
  await sheet.getByRole("switch", { name: "Traces" }).click()
  const link = sheet.getByLabel("Trace link")
  await link.fill("https://grafana.example.test/explore")
  await expect(sheet.getByText("Put {traceId} where the trace's id goes.")).toBeVisible()
  const save = sheet.getByRole("button", { name: "Add drain" })
  await expect(save).toBeDisabled()
  await link.fill("https://grafana.example.test/explore?traceId={traceId}")
  await save.click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0].body).toEqual({
    name: "Tempo",
    kind: "otlp",
    endpoint: "http://127.0.0.1:4318",
    enabled: true,
    streams: ["traces"],
    traceUrl: "https://grafana.example.test/explore?traceId={traceId}",
    projects: [],
    headers: [],
  })

  // Loki and JSON lines take logs alone, so their drains offer no traces.
  await page.getByRole("button", { name: "Add OpenTelemetry" }).click()
  const next = page.getByRole("dialog", { name: "Add drain" })
  await expect(next.getByRole("switch", { name: "Traces" })).toHaveCount(1)
  await next.getByRole("radio", { name: /Grafana Loki/ }).click()
  await expect(next.getByRole("switch", { name: "Traces" })).toHaveCount(0)
})
