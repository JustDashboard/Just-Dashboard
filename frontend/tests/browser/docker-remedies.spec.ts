import { expect, test, type Page } from "@playwright/test"
import { iso, json, mockHost, now } from "./host-fixture"

/**
 * A container's configuration as the Configuration tab changes it: a
 * standalone container's specification read back with its credentials,
 * previewed before anything runs and replaced only after a confirmation that
 * says what is lost; a compose container sent to its compose file instead.
 */

/** The inspect document, as small as Settings reads it. */
const RAW = {
  Id: "web-id",
  Name: "/web",
  Config: { Image: "nginx:1.27", Env: ["TOKEN=preserved-fixture"], Cmd: ["nginx"] },
  HostConfig: { NetworkMode: "bridge", LogConfig: { Type: "json-file", Config: {} } },
  State: { Status: "running" },
}

const COMPOSE_FILE = `services:
  web:
    image: nginx:1.27
    environment:
      TOKEN: preserved-fixture
`

/** What the code editor holds; Monaco draws only the lines in view. */
function editorValue(page: Page) {
  return page.evaluate(() => {
    type Editor = { getValue(): string }
    const monaco = (window as unknown as { monaco?: { editor: { getEditors(): Editor[] } } }).monaco
    return monaco?.editor.getEditors()[0]?.getValue() ?? ""
  })
}

/** Puts a whole draft in the editor, as a paste would. */
function setEditorValue(page: Page, text: string) {
  return page.evaluate((next) => {
    type Editor = { setValue(value: string): void }
    const monaco = (window as unknown as { monaco: { editor: { getEditors(): Editor[] } } }).monaco
    monaco.editor.getEditors()[0].setValue(next)
  }, text)
}

async function mockDockerRemedies(page: Page, compose = false) {
  await mockHost(page)
  const mutations: { method: string; path: string; body: unknown }[] = []
  const container = {
    id: "web-id",
    name: "web",
    names: ["web"],
    image: "nginx:1.27",
    state: "running",
    status: "Up 2 hours",
    ports: [],
    labels: compose
      ? { "com.docker.compose.project": "website", "com.docker.compose.service": "web" }
      : {},
    networks: [],
    createdAt: iso(now),
    memoryLimit: 0,
  }
  const recommendation = {
    id: "container.norestart.web-id",
    severity: "recommendation",
    class: "configuration",
    title: "web has no restart policy",
    detail: "The service will not start after a reboot.",
    target: "web",
    targetId: "web-id",
    scope: "container",
    action: "set-restart",
    actionLabel: "Set a restart policy",
  }
  const finding = {
    ...recommendation,
    id: "container.logs.web-id",
    severity: "warning",
    class: "storage",
    title: "web has written 500 MB of logs",
    detail: "An unrotated 500 MB log file is using this host's disk.",
    action: "cap-logs",
    actionLabel: "Cap the log size",
  }
  await page.route("**/api/v1/docker/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (route.request().method() !== "GET") {
      mutations.push({
        method: route.request().method(),
        path,
        body: route.request().postDataJSON(),
      })
      return json(route, { warnings: [] })
    }
    if (path === "/docker/health")
      return json(route, {
        status: "warning",
        checked: 1,
        checkedAt: iso(now),
        findings: [finding, recommendation],
        attention: { total: 2, issues: 1, recommendations: 1, critical: 0, warning: 1, info: 0 },
        runtime: {
          status: "ok",
          total: 1,
          running: 1,
          healthy: 0,
          noHealthcheck: 1,
          starting: 0,
          unhealthy: 0,
          paused: 0,
          restarting: 0,
          dead: 0,
          removing: 0,
          exited: 0,
          created: 0,
        },
      })
    if (path === "/docker/containers/") return json(route, [container])
    if (path === "/docker/containers/web-id/failure")
      return json(route, {
        containerId: "web-id",
        name: "web",
        checkedAt: new Date().toISOString(),
        state: "running",
        headline: "web is running",
        confidence: "observed",
        evidence: [],
        restarts: { count: 0, recent: 0, looping: false },
        suggestions: [],
      })
    if (path === "/docker/containers/web-id/spec")
      return json(route, { name: "web", image: "nginx:1.27", start: true })
    // The page reads the container's own events for a kill for memory; an
    // empty record is a feed, not a list.
    if (path === "/docker/events") return json(route, { listening: true, buffered: 0, events: [] })
    if (path === "/docker/containers/web-id/raw") return json(route, RAW)
    if (path === "/docker/stacks/website/config")
      return json(route, { path: "/srv/website/compose.yaml", content: COMPOSE_FILE })
    if (path === "/docker/containers/web-id")
      return json(route, {
        ...container,
        composeStack: compose ? "website" : undefined,
        composeService: compose ? "web" : undefined,
        entrypoint: [],
        command: "nginx",
        restartPolicy: "",
        restartCount: 0,
        env: [],
        mounts: [],
        writableBytes: 0,
        health: { status: "none", failingStreak: 0, log: [] },
      })
    if (path === "/docker/disk-usage")
      return json(route, {
        layersSize: 1000,
        imagesSize: 1500,
        containersSize: 100,
        volumesSize: 500,
        buildCacheSize: 200,
        sharedLayers: 500,
        writable: [],
        definitions: [],
        images: { total: 1, active: 1, size: 1000, reclaimable: 0 },
        containers: { total: 1, active: 1, size: 100, reclaimable: 0 },
        volumes: { total: 0, active: 0, size: 0, reclaimable: 0 },
        buildCache: { total: 0, active: 0, size: 0, reclaimable: 0 },
      })
    if (path === "/docker/ping" || path === "/docker/info")
      return json(route, { available: true, serverVersion: "29.8.1" })
    return json(route, [])
  })
  return mutations
}

test("reviewed configuration replacement preserves credentials and needs explicit confirmation", async ({
  page,
}) => {
  const writes = await mockDockerRemedies(page)
  const spec = {
    name: "web",
    image: "nginx:latest",
    env: [{ name: "TOKEN", value: "preserved-fixture" }],
    limits: { memoryMb: 256 },
    mounts: [{ type: "volume", source: "web-data", target: "/data" }],
    start: true,
  }
  const previews: unknown[] = []
  // The container each preview was asked as the replacement of: the server
  // says what will not be carried only when it knows which one is replaced.
  const replacing: (string | null)[] = []
  const mutations: { path: string; body: unknown }[] = []
  const detail = (id: string) => ({
    id,
    name: "web",
    image: spec.image,
    state: "running",
    entrypoint: [],
    command: "nginx",
    env: ["TOKEN=preserved-fixture"],
    mounts: spec.mounts,
    ports: [],
    labels: {},
    networks: [],
    restartPolicy: "",
    restartCount: 0,
    memoryLimit: 268435456,
  })
  await page.route("**/api/v1/docker/containers/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (path.endsWith("/spec")) return json(route, spec)
    if (path.endsWith("/preview")) {
      previews.push(route.request().postDataJSON())
      // Only a preview made as this container's replacement can say what the
      // replacement keeps and what it cannot.
      const asked = new URL(route.request().url()).searchParams.get("replacing")
      replacing.push(asked)
      return json(route, {
        run: "docker run reviewed",
        compose: "services:\n  web:\n    image: nginx:1.27.5",
        ...(asked === "web-id" ? { dropped: ["network aliases"] } : {}),
      })
    }
    if (path.endsWith("/recreate")) {
      mutations.push({ path, body: route.request().postDataJSON() })
      return json(route, { id: "replacement-id", name: "web", warnings: [], started: true })
    }
    if (path.endsWith("/failure"))
      return json(route, {
        containerId: "web-id",
        name: "web",
        checkedAt: new Date().toISOString(),
        state: "running",
        headline: "web is running",
        confidence: "observed",
        evidence: [],
        restarts: { count: 0, recent: 0, looping: false },
        suggestions: [],
      })
    if (path.endsWith("/web-id")) return json(route, detail("web-id"))
    if (path.endsWith("/replacement-id")) return json(route, detail("replacement-id"))
    return route.fallback()
  })
  await page.goto("/docker/containers/web-id?tab=configure")
  // Settings first; the specification is read only once Edit is opened.
  await expect(page.getByRole("heading", { name: "Runs" })).toBeVisible()
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  // The specification read back keeps the credential, so the replacement does too.
  await expect.poll(() => editorValue(page)).toContain("preserved-fixture")
  expect(JSON.parse(await editorValue(page))).toEqual(spec)

  const edited = { ...spec, image: "nginx:1.27.5" }
  await setEditorValue(page, JSON.stringify(edited, null, 2))
  await page.getByRole("button", { name: "Preview", exact: true }).click()
  await expect(page.getByText("image: nginx:1.27.5")).toBeVisible()
  // What the replacement will not carry is said before it is asked for.
  await expect(page.getByText("Not carried: network aliases")).toBeVisible()
  expect(previews).toEqual([edited])
  expect(replacing).toEqual(["web-id"])
  expect(mutations).toHaveLength(0)
  expect(writes).toHaveLength(0)

  await page.getByRole("button", { name: "Replace", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Replace web", exact: true })
  await expect(dialog).toContainText("Changes image.")
  await expect(dialog).toContainText(/anything written only inside it are lost/)
  await expect(dialog).toContainText("Not carried: network aliases.")
  expect(mutations).toHaveLength(0)
  expect(writes).toHaveLength(0)
  await dialog.getByRole("button", { name: "Replace", exact: true }).click()
  await expect.poll(() => mutations.length).toBe(1)
  expect(mutations[0]).toEqual({
    path: "/docker/containers/web-id/recreate",
    body: { spec: edited },
  })
  expect(writes).toHaveLength(0)
  await expect(page).toHaveURL(/\/docker\/containers\/replacement-id\?tab=configure$/)
})

test("a read of the old container that is gone as the replacement lands keeps the page on the replacement", async ({
  page,
}) => {
  await page.clock.install()
  await mockDockerRemedies(page)
  const spec = { name: "web", image: "nginx:latest", limits: {}, start: true }
  const detail = (id: string) => ({
    id,
    name: "web",
    image: spec.image,
    state: "running",
    entrypoint: [],
    command: "nginx",
    env: [],
    mounts: [],
    ports: [],
    labels: {},
    networks: [],
    restartPolicy: "",
    restartCount: 0,
  })
  // The server removes the old container last, just before it answers: a
  // poll of the old one in flight then is answered 404, and the page's "gone,
  // back to the list" raced the move to the replacement.
  let recreate: (() => Promise<void>) | undefined
  let oldRead: (() => Promise<void>) | undefined
  await page.route("**/api/v1/docker/containers/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (path.endsWith("/spec")) return json(route, spec)
    if (path.endsWith("/preview"))
      return json(route, { run: "docker run", compose: "services:\n  web:\n    image: nginx:1" })
    if (path.endsWith("/recreate")) {
      recreate = () =>
        json(route, { id: "replacement-id", name: "web", warnings: [], started: true })
      return
    }
    if (path.endsWith("/web-id")) {
      if (!recreate) return json(route, detail("web-id"))
      oldRead = () =>
        route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({ error: "No such container" }),
        })
      return
    }
    if (path.endsWith("/replacement-id")) return json(route, detail("replacement-id"))
    return route.fallback()
  })
  await page.goto("/docker/containers/web-id?tab=configure")
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => editorValue(page)).toContain("nginx:latest")
  await setEditorValue(page, JSON.stringify({ ...spec, image: "nginx:1" }, null, 2))
  await page.getByRole("button", { name: "Preview", exact: true }).click()
  await expect(page.getByText("image: nginx:1")).toBeVisible()
  await page.getByRole("button", { name: "Replace", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Replace web", exact: true })
    .getByRole("button", { name: "Replace", exact: true })
    .click()
  // Start the ten-second poll while the replacement is in flight. Its answer
  // must land just after the replacement, even on a slow editor load.
  await expect.poll(() => Boolean(recreate)).toBe(true)
  await expect
    .poll(async () => {
      if (!oldRead) await page.clock.fastForward(10_000)
      return Boolean(oldRead)
    })
    .toBe(true)
  await recreate!()
  await oldRead!()
  await expect(page).toHaveURL(/\/docker\/containers\/replacement-id\?tab=configure$/)
  // Fixed wait for a non-event: the late "gone" does not move the page off the replacement.
  await page.waitForTimeout(1500)
  await expect(page).toHaveURL(/\/docker\/containers\/replacement-id\?tab=configure$/)
})

test("Compose configuration opens its owning file without recommendation cards", async ({
  page,
}) => {
  const specs: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/spec")) specs.push(request.url())
  })
  const writes = await mockDockerRemedies(page, true)
  await page.goto("/docker/containers/web-id?tab=configure")
  // Its settings are its service's block in the compose file, and Edit opens that file.
  await expect(page.getByLabel("The web service in compose.yaml")).toContainText(
    "image: nginx:1.27",
  )
  await expect(page.getByRole("link", { name: "Edit website's compose file" })).toHaveAttribute(
    "href",
    "/docker/stacks/website?tab=compose",
  )
  // No specification to replace it from: compose would put its own back.
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0)
  await expect(page.locator(".monaco-editor")).toHaveCount(0)
  await expect(page.getByText("web has no restart policy")).toHaveCount(0)
  await expect(page.getByText("web has written 500 MB of logs")).toHaveCount(0)
  expect(specs).toEqual([])
  expect(writes).toEqual([])
})
