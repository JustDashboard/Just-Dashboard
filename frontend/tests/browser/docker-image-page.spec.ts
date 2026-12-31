import { expect, test, type Page, type Route } from "@playwright/test"
import { openPageViews } from "./page-views"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import { expectPressBox } from "./press-box"
import { expectToolFrame } from "./detail-frame"
import { IMAGES, imageDetail, imageRaw, mockImages } from "./docker-images-fixture"
import { risen, stillFrame } from "./risen"
import { rowHeights } from "./row-heights"

/**
 * /docker/images/<id>: one image as the whole page. The back line, its
 * identity line with its verbs, and three views: the
 * Overview read in the gutter (where it comes from, who runs it, where its
 * size went), Layers (every step of its build with the picked one read
 * beside it) and Configuration (its settings and the inspect document they
 * are read from), both full-height workbenches. The fixture is the
 * Images page's: fourteen images, two of them behind their registry.
 */

const hex = (seed: string) => seed.repeat(32)
const NGINX = hex("a1")
const MONGO = hex("fa")
const ACME = hex("b7")
const UNTAGGED = hex("cd")

const identity = (page: Page) => page.locator("[data-slot=image-identity]")
const tabs = (page: Page) => page.getByRole("tablist")
const steps = (page: Page) => page.locator("[data-slot=image-steps] [data-slot=table-body] tr")
const stepPane = (page: Page) => page.locator("[data-slot=image-step]")
const listed = (page: Page) => page.getByRole("radiogroup", { name: "Steps listed" })
const inspectSection = (page: Page) => page.locator("[data-slot=docker-inspect-section]")
const inspectPanel = (page: Page) => page.locator("[data-slot=docker-inspect]")
const section = (page: Page, name: string) =>
  page.locator("section").filter({ has: page.getByRole("heading", { name, exact: true }) })

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
}

/** An image the fixture does not hold, answered at its id and at any other handle given. */
async function mockOne(page: Page, detail: { id: string }, handles: string[] = []) {
  const asked: string[] = []
  for (const handle of [detail.id, ...handles]) {
    await page.route(`**/api/v1/docker/images/${encodeURIComponent(handle)}`, (route) => {
      if (route.request().method() !== "GET") return route.fallback()
      asked.push(new URL(route.request().url()).pathname)
      return json(route, detail)
    })
  }
  return asked
}

async function sideways(page: Page) {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
}

test("an image's page is the image alone: its line, three views, and the Overview", async ({
  page,
}) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${NGINX}`)

  const line = identity(page)
  await expect(line).toHaveAttribute("data-layout", "project")
  await expect(line.getByText("nginx:1.27-alpine")).toBeVisible()
  await expect(line.locator("img")).toHaveAttribute("src", "/logos/nginx.svg")
  await expect(line.getByText("Update available")).toBeVisible()
  await expect(line).toContainText("48.0 MB")
  await expect(line).toContainText("built 41d")
  await expect(line).toContainText("used by 2 containers")
  await expect(line.getByRole("button", { name: "Pull", exact: true })).toBeVisible()

  // No rail, no walk, no picture and no row of figures: the image is the page.
  await expect(page.locator("[data-slot=image-rail]")).toHaveCount(0)
  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
  await expect(page.locator('[data-slot="stat-grid"]')).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Next image" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Previous image" })).toHaveCount(0)

  await expect(tabs(page).getByRole("tab")).toHaveText([
    "Overview",
    /^Layers\s*5$/,
    "Configuration",
  ])
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true")

  // Where it comes from, and what the registry last said.
  const source = section(page, "Source")
  await expect(source).toContainText("Docker Hub")
  await expect(page.getByText("Update available", { exact: true })).toHaveCount(1)
  await expect(source.locator("time")).toHaveText(/ago|just now/)
  await expect(source).toContainText("1.27-alpine moves")
  await expect(source.getByRole("button", { name: "Check Docker Hub again" })).toBeVisible()

  // Who runs it, as a table of ways to each container.
  const users = page.getByRole("region", { name: "Containers made from it" })
  await expect(users).toContainText("2 of 2 containers running")
  await expect(users.getByRole("link", { name: "Open web" })).toHaveAttribute(
    "href",
    "/docker/containers/1111111111111111",
  )
  await expect(users.getByRole("link", { name: "Open docs" })).toBeVisible()
  await expect(users.getByRole("link", { name: "site" }).first()).toHaveAttribute(
    "href",
    "/docker/stacks/site",
  )

  // Where its size went: the three layers that hold most of it.
  const largest = section(page, "Largest layers")
  await expect(largest).toContainText("5 layers · 48.0 MB")
  const rows = largest.locator("[data-slot=rank-row]")
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText("RUN")
  await expect(rows.first()).toContainText("set -x")
  await expect(rows.first()).toContainText("28.9 MB")
  // No bar grows from row to row.
  await expect(largest.locator(".bg-meter-track")).toHaveCount(0)

  // A layer opens its step in Layers.
  await rows.nth(1).click()
  await expect(page).toHaveURL(new RegExp(`/docker/images/${NGINX}\\?tab=layers$`))
  await expect(stepPane(page)).toContainText("Step 3")
  await expect(stepPane(page)).toContainText("curl ca-certificates tzdata")
})

test("Layers lists the steps that hold bytes, opens on the largest, and reads the picked one beside", async ({
  page,
}) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${NGINX}?tab=layers`)

  const view = page.locator("[data-slot=image-layers]")
  await expect(view).toContainText("5 layers · 48.0 MB")
  await expect(listed(page).getByRole("radio", { name: "Layers" })).toBeChecked()
  await expect(steps(page)).toHaveCount(5)
  // Build order: the base first.
  await expect(steps(page).first()).toContainText("ADD")
  await expect(steps(page).first()).toContainText("7.8 MB")
  const heights = await rowHeights(steps(page))
  expect(new Set(heights).size, `step heights ${heights.join(", ")}`).toBe(1)

  // It opens on the step that made it big, read whole beside the list.
  const picked = page.getByRole("button", { name: /^Step 4 of 9: RUN set -x/ })
  await expect(picked).toHaveAttribute("aria-current", "true")
  await expect(stepPane(page)).toContainText("Step 4")
  await expect(stepPane(page)).toContainText("of 9")
  await expect(stepPane(page)).toContainText("adds 28.9 MB")
  await expect(stepPane(page).getByLabel("Instruction")).toContainText("linux-headers")
  // Nothing opens over the list.
  await expect(page.locator("[data-slot=popover-content]")).toHaveCount(0)

  // Every step, the ones that only set metadata too.
  await listed(page).getByRole("radio", { name: "Every step" }).click()
  await expect(steps(page)).toHaveCount(9)
  await expect(view).toContainText("9 steps")
  const env = steps(page).filter({ hasText: "NGINX_VERSION" })
  await expect(env).toContainText("—")
  await env.getByRole("button").click()
  await expect(stepPane(page)).toContainText("Step 2")
  await expect(stepPane(page)).toContainText("adds nothing to the size")
  await expect(env).toHaveAttribute("data-state", "selected")
  // The same row height whichever view and whichever row is picked.
  const after = await rowHeights(steps(page))
  expect(new Set([...heights, ...after]).size, `step heights ${after.join(", ")}`).toBe(1)

  // The filter reads the instructions.
  await page.getByLabel("Filter the steps").fill("apk add")
  await expect(steps(page)).toHaveCount(2)
  await expect(view).toContainText("2 of 9 steps")
  await expect(steps(page).locator('[aria-current="true"]')).toHaveCount(1)
  await expect(stepPane(page)).toContainText("apk add")
  await page.getByLabel("Filter the steps").fill("no such step")
  await expect(view).toContainText("No step matches “no such step”.")
  await expect(stepPane(page)).toHaveCount(0)
  await page.getByLabel("Filter the steps").press("Escape")
  await expect(stepPane(page)).toContainText("Step 2")
  await listed(page).getByRole("radio", { name: "Layers" }).click()
  await expect(stepPane(page)).toContainText("Step 4")
})

test("a step's build arguments are read beside it, not in its instruction", async ({ page }) => {
  await mockImages(page)
  const detail = {
    ...imageDetail(IMAGES[0].id),
    id: `sha256:${hex("91")}`,
    repoTags: ["acme/worker:3"],
    repoDigests: [],
    usedBy: [],
    localBuild: true,
    layers: [
      {
        id: `sha256:${hex("91")}`,
        created: IMAGES[0].created,
        createdBy: "RUN |2 NODE_ENV=production APP_NAME=night shift /bin/sh -c npm ci --omit=dev",
        size: 24 * 1024 * 1024,
        tags: ["acme/worker:3"],
      },
      {
        id: "<missing>",
        created: IMAGES[0].created,
        createdBy: "/bin/sh -c #(nop) ADD file:bc7e1f1a4f8b3d2c in / ",
        size: 8 * 1024 * 1024,
        tags: [],
      },
    ],
  }
  await mockOne(page, detail)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${hex("91")}?tab=layers`)

  const run = page.getByRole("button", { name: "Step 2 of 2: RUN npm ci --omit=dev" })
  await expect(run).toBeVisible()
  await expect(run).not.toContainText("NODE_ENV")
  const args = stepPane(page).getByRole("region", { name: "Build arguments" })
  await expect(args).toContainText("NODE_ENV")
  await expect(args).toContainText("production")
  // A value with a space in it stays whole.
  await expect(args).toContainText("night shift")
  // The last step names the image it finishes.
  await expect(stepPane(page)).toContainText("Ends")
  await expect(stepPane(page)).toContainText("acme/worker:3")
})

test("the old addresses land on the views that hold them now", async ({ page }) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })

  // History was every step: it is Layers with every step listed.
  await page.goto(`/docker/images/${NGINX}?tab=history`)
  await expect(page.getByRole("tab", { name: /^Layers/ })).toHaveAttribute("aria-selected", "true")
  await expect(listed(page).getByRole("radio", { name: "Every step" })).toBeChecked()
  await expect(steps(page)).toHaveCount(9)
  await expect(page.getByRole("tab", { name: /^History/ })).toHaveCount(0)

  // Containers is the Overview's table.
  await page.goto(`/docker/images/${NGINX}?tab=containers`)
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("region", { name: "Containers made from it" })).toBeVisible()
  await expect(page.getByRole("tab", { name: /^Containers/ })).toHaveCount(0)

  // A link that names a view opens on it; the page's own view is not said.
  await page.goto(`/docker/images/${MONGO}?tab=configuration`)
  await expect(page.locator("[data-slot=image-configuration]")).toBeVisible()
  await page.evaluate(() => history.pushState(null, "", "?tab=inspect"))
  await expect(inspectPanel(page)).toBeInViewport()
  await page.goBack()
  await expect(inspectPanel(page)).toHaveCount(0)
  await page.getByRole("tab", { name: "Overview" }).click()
  await expect(page).toHaveURL(new RegExp(`/docker/images/${MONGO}$`))
})

test("the address that opened the sheet lands on the image's page", async ({ page }) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images?image=${encodeURIComponent(IMAGES[0].id)}`)
  await expect(page).toHaveURL(new RegExp(`/docker/images/${NGINX}$`))
  await expect(identity(page).getByText("nginx:1.27-alpine")).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("a reference with a registry host and a slash resolves to the image's own address", async ({
  page,
}) => {
  await mockImages(page)
  const id = `sha256:${hex("9a")}`
  const detail = {
    ...imageDetail(IMAGES[0].id),
    id,
    repoTags: ["ghcr.io/acme/api:main"],
    repoDigests: [`ghcr.io/acme/api@sha256:${hex("9b")}`],
    ref: "ghcr.io/acme/api:main",
    usedBy: [],
    movingTag: false,
  }
  const asked = await mockOne(page, detail, ["ghcr.io/acme/api:main"])
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images/ghcr.io%2Facme%2Fapi%3Amain")

  await expect(identity(page).getByText("ghcr.io/acme/api:main")).toBeVisible()
  // One escaped segment reached the API, not three path segments.
  expect(asked[0]).toBe("/api/v1/docker/images/ghcr.io%2Facme%2Fapi%3Amain")
  await expect(page).toHaveURL(new RegExp(`/docker/images/${hex("9a")}$`))
  const source = section(page, "Source")
  await expect(source).toContainText("ghcr.io")
  await expect(source).toContainText("acme/api")

  // The address changed without a remount. F5 should still reach this image and preserve its tab.
  const before = asked.length
  const address = page.url()
  const document = await page.evaluateHandle(() => window.document)
  await page.keyboard.press("F5")
  await expect.poll(() => asked.length).toBeGreaterThan(before)
  await expect(page).toHaveURL(address)
  expect(await document.evaluate((previous) => previous === window.document)).toBe(true)
  await document.dispose()
  await expect(source).toBeVisible()
})

test("the containers are rows of one height, each a way to its page and its project", async ({
  page,
}) => {
  await mockImages(page)
  const detail = {
    ...imageDetail(IMAGES[0].id),
    id: `sha256:${hex("9c")}`,
    repoTags: ["nginx:1.27-alpine"],
    usedBy: [
      {
        id: "1111111111111111",
        name: "site-web-1",
        state: "running",
        stack: "site",
        service: "web",
      },
      { id: "5555555555555555", name: "standalone", state: "exited" },
      { id: "6666666666666666", name: "third", state: "running", stack: "site" },
      { id: "7777777777777777", name: "fourth", state: "running" },
    ],
  }
  await mockOne(page, detail)
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/docker/images/${hex("9c")}`)
    const table = page.getByRole("region", { name: "Containers made from it" })
    await expect(table).toContainText("3 of 4 containers running")
    const rows = table.locator("[data-slot=table-body] tr")
    await expect(rows).toHaveCount(4)
    await expect(rows.first().getByRole("link", { name: "Open site-web-1" })).toHaveAttribute(
      "href",
      "/docker/containers/1111111111111111",
    )
    await expect(rows.nth(1)).toContainText("exited")
    await expect(rows.first().getByRole("link", { name: "site", exact: true })).toBeVisible()
    if (width > 640) {
      await expect(rows.first()).toContainText("site· web")
      await expect(rows.nth(3)).toContainText("—")
    }
    await risen(page)
    const heights = await rowHeights(rows)
    expect(new Set(heights).size, `row heights at ${width}: ${heights.join(", ")}`).toBe(1)
  }
})

test("configuration reads how it runs and how it is named from the inspect document", async ({
  page,
}) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${hex("b2")}?tab=configuration`)

  await expect(page.getByRole("radiogroup", { name: "Configuration view" })).toHaveCount(0)
  const runs = section(page, "Runs")
  await expect(runs.getByLabel("Command")).toContainText("/docker-entrypoint.sh nginx -g")
  await expect(runs).toContainText("root")
  await expect(runs).toContainText("80/tcp")
  await expect(runs).toContainText("/var/lib/postgresql/data")
  await expect(runs).toContainText("SIGQUIT")
  await expect(runs).toContainText("linux/amd64")

  const names = section(page, "Names")
  await expect(names).toContainText(`sha256:${hex("b2")}`)
  await expect(names).toContainText("postgres:16")
  await expect(names).toContainText(`postgres@sha256:${hex("e2")}`)
  await expect(names.getByRole("button", { name: "Copy tag postgres:16" })).toBeVisible()
  await expect(names.getByRole("button", { name: /^Copy digest postgres@/ })).toBeVisible()
  await expect(names).toContainText("moving tag")
  await names.getByRole("button", { name: "What a moving tag means" }).hover()
  await expect(page.getByRole("tooltip")).toContainText("may resolve to another image")

  await expect(page.getByRole("heading", { name: "Environment" })).toBeVisible()
  await expect(page.getByText("NGINX_VERSION").first()).toBeVisible()

  // The document they are read from, integrated at the foot.
  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  await inspectPanel(page)
    .getByRole("button", { name: /^Everything/ })
    .click()
  await expect(
    inspectPanel(page)
      .getByText(/overlay2/)
      .first(),
  ).toBeVisible()
  await inspectPanel(page)
    .getByRole("button", { name: /^RootFS/ })
    .click()
  await expect(
    inspectPanel(page)
      .getByText(/"layers"/)
      .first(),
  ).toBeVisible()
  await inspectPanel(page).getByLabel("Filter the inspect document").fill("no-such-field")
  await expect(inspectPanel(page).getByText(/Nothing in .* matches/)).toBeVisible()
  await inspectSection(page).getByRole("button", { name: "Close" }).click()
  await expect(inspectPanel(page)).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Runs" })).toBeVisible()
})

test("a credential in an image's command or labels is masked until revealed", async ({ page }) => {
  await mockImages(page)
  const raw = imageRaw(IMAGES[0].id)
  await page.route(`**/api/v1/docker/images/*/raw`, (route) =>
    json(route, {
      ...raw,
      Config: {
        ...raw.Config,
        Env: [...(raw.Config.Env ?? []), "DATABASE_URL=postgres://app:url-pass@db:5432/app"],
        Cmd: ["nginx", "--password", "flag-pass"],
        Labels: { "traefik.http.middlewares.auth.basicauth.users": "admin:label-hash" },
      },
    }),
  )
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${NGINX}?tab=configuration`)

  const runs = section(page, "Runs")
  await expect(runs).toContainText("nginx --password")
  await expect(runs).not.toContainText("flag-pass")
  // The command and the label: what Settings draws.
  await page.getByRole("button", { name: "Reveal 2" }).click()
  await expect(runs).toContainText("flag-pass")
  await page.getByRole("button", { name: "Hide", exact: true }).click()
  await expect(runs).not.toContainText("flag-pass")
  await page.getByRole("button", { name: "Reveal 2" }).click()

  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  await inspectPanel(page)
    .getByRole("button", { name: /^Config/ })
    .click()
  await expect(
    inspectPanel(page)
      .getByText(/DATABASE_URL/)
      .first(),
  ).toBeVisible()
  for (const secret of ["flag-pass", "url-pass", "label-hash"])
    await expect(inspectPanel(page).getByText(new RegExp(secret))).toHaveCount(0)
  // The environment, the command and the label.
  await expect(inspectPanel(page).getByRole("button", { name: "Reveal 3" })).toBeVisible()
  // The filter reads what is drawn, so a masked value is not found by searching for it.
  await inspectPanel(page).getByLabel("Filter the inspect document").fill("url-pass")
  await expect(inspectPanel(page).getByText(/Nothing in .* matches/)).toBeVisible()
  await inspectPanel(page).getByLabel("Filter the inspect document").fill("")
  await inspectPanel(page).getByRole("button", { name: "Reveal 3" }).click()
  await expect(
    inspectPanel(page)
      .getByText(/url-pass/)
      .first(),
  ).toBeVisible()
  await inspectSection(page).getByRole("button", { name: "Close" }).click()
  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  await expect(inspectPanel(page).getByRole("button", { name: "Reveal 3" })).toBeVisible()
  await expect(inspectPanel(page).getByText(/url-pass/)).toHaveCount(0)
})

test("a credential in a build step is masked in Layers and the Overview until revealed", async ({
  page,
}) => {
  await mockImages(page)
  const created = IMAGES[0].created
  const MB = 1024 * 1024
  const detail = {
    ...imageDetail(IMAGES[0].id),
    layers: [
      {
        id: `sha256:${NGINX}`,
        created,
        createdBy: "RUN |1 API_TOKEN=arg-pass /bin/sh -c ./setup --password flag-pass",
        size: 30 * MB,
        tags: [],
      },
      {
        id: "<missing>",
        created,
        createdBy: "/bin/sh -c #(nop)  ENV DB_PASSWORD=env-pass",
        size: 0,
        tags: [],
      },
      {
        id: "<missing>",
        created,
        createdBy: "/bin/sh -c #(nop) ADD file:abc in / ",
        size: 8 * MB,
        tags: [],
      },
    ],
  }
  await mockOne(page, detail)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${NGINX}`)

  const largest = section(page, "Largest layers")
  await expect(largest).toContainText("./setup --password")
  await expect(largest).not.toContainText("flag-pass")
  // The section's way on names where it lands: the layers.
  await largest.getByRole("button", { name: "All layers" }).click()
  await expect(page).toHaveURL(new RegExp(`/docker/images/${NGINX}\\?tab=layers$`))
  await expect(listed(page).getByRole("radio", { name: "Layers" })).toBeChecked()

  await listed(page).getByRole("radio", { name: "Every step" }).click()
  await expect(steps(page)).toHaveCount(3)
  const workbench = page.locator("[data-slot=image-layers]")
  for (const secret of ["arg-pass", "flag-pass", "env-pass"])
    await expect(workbench).not.toContainText(secret)
  // The filter reads what is drawn, so a masked value is not found by searching for it.
  await page.getByLabel("Filter the steps").fill("env-pass")
  await expect(workbench).toContainText("No step matches")
  await page.getByLabel("Filter the steps").fill("")
  await page.getByRole("button", { name: "Reveal 3" }).click()
  await expect(stepPane(page)).toContainText("flag-pass")
  await expect(stepPane(page).getByRole("region", { name: "Build arguments" })).toContainText(
    "arg-pass",
  )
  await expect(workbench).toContainText("env-pass")
  await page.getByRole("button", { name: "Hide", exact: true }).click()
  await expect(workbench).not.toContainText("flag-pass")
})

test("labels that are not the publisher's facts wait behind a button that says so, and an ONBUILD credential is masked", async ({
  page,
}) => {
  await mockImages(page)
  const raw = imageRaw(IMAGES[0].id)
  let labels: Record<string, string> = { maintainer: "Example Team", "com.example.build": "41" }
  await page.route(`**/api/v1/docker/images/*/raw`, (route) =>
    json(route, {
      ...raw,
      Config: {
        ...raw.Config,
        Labels: labels,
        OnBuild: ["RUN ./configure --password onbuild-pass"],
      },
    }),
  )
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${NGINX}?tab=configuration`)

  const runs = section(page, "Runs")
  await expect(runs).toContainText("./configure --password")
  await expect(runs).not.toContainText("onbuild-pass")
  // No fact is listed, so the button says Show, and its name starts with it.
  const shown = section(page, "Labels")
  await shown.getByRole("button", { name: "Show 2 labels" }).click()
  await expect(page.getByRole("list", { name: "Labels" })).toContainText("com.example.build")
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Reveal 1" }).click()
  await expect(runs).toContainText("onbuild-pass")

  // Under a publisher's fact the rest are "N more".
  labels = { "org.opencontainers.image.source": "https://example.com/src", maintainer: "Example" }
  await page.reload()
  await expect(section(page, "Labels")).toContainText("https://example.com/src")
  await expect(section(page, "Labels").getByRole("button", { name: "1 more label" })).toHaveText(
    "1 more",
  )
})

test("an image nothing runs is asked about on Check, and can be removed from the Overview", async ({
  page,
}) => {
  const mocks = await mockImages(page)
  const checks: string[] = []
  await page.route("**/api/v1/docker/images/updates?*", (route) => {
    checks.push(new URL(route.request().url()).search)
    return json(route, {
      "mongo:7": { ref: "mongo:7", state: "current", checkedAt: new Date().toISOString() },
    })
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${MONGO}`)

  await expect(identity(page).getByText("Not in use")).toBeVisible()
  const source = section(page, "Source")
  await expect(source).toContainText("Not asked: nothing runs it")
  await source.getByRole("button", { name: "Check Docker Hub again" }).click()
  await expect(source).toContainText("Current")
  expect(checks).toEqual(["?refs=mongo%3A7&refresh=true"])
  await expect(identity(page).getByText("Current")).toBeVisible()

  await expect(page.locator("[data-slot=image-unused]")).toHaveText(
    "Nothing uses it. Removing it frees up to 712.0 MB.",
  )
  await section(page, "Containers").getByRole("button", { name: "Remove" }).click()
  await page
    .getByRole("dialog", { name: "Delete image" })
    .getByRole("button", { name: "Delete" })
    .click()
  await expect
    .poll(() => mocks.calls.join("\n"))
    .toContain(`DELETE /docker/images/sha256%3A${MONGO}`)
  // The image is gone, so the page is too.
  await expect(page).toHaveURL(/\/docker\/images$/)
  await expect(page.getByRole("row", { name: /mongo:7/ })).toHaveCount(0)
})

test("every verb the sheet had works from the page", async ({ page }) => {
  const mocks = await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${NGINX}`)

  // Pull is the one command, seeded with the image's own name.
  await identity(page).getByRole("button", { name: "Pull", exact: true }).click()
  const pull = page.getByRole("dialog", { name: "Pull an image" })
  await expect(pull.getByRole("textbox", { name: "Image reference" })).toHaveValue(
    "nginx:1.27-alpine",
  )
  await pull.getByRole("button", { name: "Close" }).first().click()

  // In use: Remove is drawn and Docker would refuse it.
  const more = identity(page).getByRole("button", { name: "More actions for nginx:1.27-alpine" })
  await more.click()
  await expect(page.getByRole("menuitem", { name: "Remove" })).toHaveAttribute("data-disabled", "")
  await expect(page.getByRole("menuitem", { name: "Copy name" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Copy ID" })).toBeVisible()
  await page.getByRole("menuitem", { name: "Tag…" }).click()
  const tag = page.getByRole("dialog", { name: "Tag nginx:1.27-alpine" })
  const field = tag.getByRole("textbox", { name: "New tag" })
  await expect(field).toHaveValue("nginx:1.27-alpine-previous")
  // Enter twice before the first answer names it once.
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/docker/images/*/tag", async (route) => {
    await held
    return route.fallback()
  })
  try {
    await field.press("Enter")
    await expect(tag.getByRole("button", { name: "Tag", exact: true })).toBeDisabled()
    await page.keyboard.press("Enter")
  } finally {
    release()
  }
  await expect(tag).toHaveCount(0)
  expect(mocks.calls.filter((call) => call.includes("/tag "))).toEqual([
    `POST /docker/images/sha256%3A${NGINX}/tag {"tag":"nginx:1.27-alpine-previous"}`,
  ])
  // An image in use offers no Remove on its Overview.
  await expect(page.locator("[data-slot=image-unused]")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Remove" })).toHaveCount(0)
})

test("an image with two names is removed whole, and only after reading that nothing uses it", async ({
  page,
}) => {
  const mocks = await mockImages(page)
  const detail = {
    ...imageDetail(IMAGES[0].id),
    id: `sha256:${hex("9d")}`,
    repoTags: ["tools/backup:2", "registry.example.com/tools/backup:2"],
    repoDigests: [],
    usedBy: [] as { id: string; name: string; state: string }[],
    localBuild: true,
  }
  await mockOne(page, detail)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${hex("9d")}`)

  // Built here: no registry to pull from, so the command is a second name.
  await expect(identity(page).getByRole("button", { name: "Tag…" })).toBeVisible()
  await expect(identity(page).getByRole("button", { name: "Pull", exact: true })).toHaveCount(0)
  await expect(section(page, "Source")).toContainText("None: built on this server")
  await identity(page).getByRole("button", { name: "More actions for tools/backup:2" }).click()
  await page.getByRole("menuitem", { name: "Remove" }).click()
  const dialog = page.getByRole("dialog", { name: "Delete image" })
  await expect(dialog).toContainText("and its other name, registry.example.com/tools/backup:2")
  await dialog.getByRole("button", { name: "Delete" }).click()
  // Docker refuses an id two names point at unless it is forced.
  await expect
    .poll(() => mocks.calls.join("\n"))
    .toContain(`DELETE /docker/images/sha256%3A${hex("9d")}?force=true`)
})

test("a forced removal stops when a container has started using the image", async ({ page }) => {
  const mocks = await mockImages(page)
  const detail = {
    ...imageDetail(IMAGES[0].id),
    id: `sha256:${hex("9e")}`,
    repoTags: ["tools/backup:2", "tools/backup:previous"],
    repoDigests: [],
    usedBy: [] as { id: string; name: string; state: string }[],
    localBuild: true,
  }
  await mockOne(page, detail)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${hex("9e")}`)
  await expect(identity(page).getByText("tools/backup:2")).toBeVisible()
  await identity(page).getByRole("button", { name: "More actions for tools/backup:2" }).click()
  await page.getByRole("menuitem", { name: "Remove" }).click()

  // Between the page's reading and the press, somebody ran it.
  detail.usedBy = [{ id: "8888888888888888", name: "nightly", state: "exited" }]
  await page
    .getByRole("dialog", { name: "Delete image" })
    .getByRole("button", { name: "Delete" })
    .click()
  await expect(page.getByText("1 container uses this image now.")).toBeVisible()
  expect(mocks.calls.some((call) => call.startsWith("DELETE"))).toBe(false)
  await expect(identity(page)).toContainText("used by 1 container")
  await expect(page.getByRole("link", { name: "Open nightly" })).toBeVisible()
})

test("pulling a tag that moved follows the name to the new image", async ({ page }) => {
  await mockImages(page, { pull: "finish" })
  const moved = { ...imageDetail(IMAGES[0].id), id: `sha256:${hex("9f")}`, usedBy: [] }
  await mockOne(page, moved)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${NGINX}`)
  await identity(page).getByRole("button", { name: "Pull", exact: true }).click()
  // From here the name answers with the new copy.
  await page.route("**/api/v1/docker/images/nginx%3A1.27-alpine", (route) => json(route, moved))
  const dialog = page.getByRole("dialog", { name: "Pull an image" })
  await dialog.getByRole("button", { name: "Pull", exact: true }).click()
  // The dialog keeps what Docker said until it is closed; then the page moves.
  await expect(dialog.getByRole("region", { name: "Pull progress" })).toContainText("already here")
  await expect(page).toHaveURL(new RegExp(`/docker/images/${NGINX}$`))
  await dialog.getByRole("button", { name: "Done" }).click()
  await expect(page).toHaveURL(new RegExp(`/docker/images/${hex("9f")}$`))
})

test("a reader without control sees the image and no verb it cannot use", async ({ page }) => {
  await mockImages(page, { capabilities: ["read"] })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${MONGO}`)

  await expect(identity(page).getByText("mongo:7")).toBeVisible()
  await expect(page.locator("[data-slot=image-unused]")).toBeVisible()
  await expect(page.getByRole("button", { name: "Pull", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Tag…" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Remove" })).toHaveCount(0)
  await identity(page).getByRole("button", { name: "More actions for mongo:7" }).click()
  await expect(page.getByRole("menuitem")).toHaveText(["Copy name", "Copy ID"])
})

for (const width of [1440, 390]) {
  test(`the page has its shape before the image lands, and holds it, at ${width}px`, async ({
    page,
  }) => {
    await mockImages(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(`**/api/v1/docker/images/sha256%3A${NGINX}`, async (route) => {
      await held
      return route.fallback()
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/docker/images/${NGINX}`)

    const line = identity(page)
    await openPageViews(page)
    const strip = tabs(page)
    const boxes = async () => {
      // Wait for the phone picker to finish opening before comparing positions.
      await stillFrame(page)
      return {
        line: await line.boundingBox(),
        strip: await strip.boundingBox(),
        // Each tab where it stands: Layers' count lands inside a room held
        // for it, so Configuration does not move when it does.
        tabs: await strip.getByRole("tab").evaluateAll((all) =>
          all.map((tab) => {
            const box = tab.getBoundingClientRect()
            return [box.x, box.width]
          }),
        ),
      }
    }
    await expect(line).toContainText("Reading the image…")
    await expect(strip.getByRole("tab")).toHaveCount(3)
    await expect(strip.getByRole("tab", { name: "Layers" })).toHaveText("Layers")
    await expect(page.locator("[data-slot=skeleton]").first()).toBeVisible()
    const before = await boxes()

    release()
    await expect(line.getByText("nginx:1.27-alpine")).toBeVisible()
    await expect(strip.getByRole("tab", { name: /^Layers/ })).toHaveText(/^Layers\s*\d+$/)
    expect(await boxes()).toEqual(before)

    // The phone picker keeps the page behind it out of the accessibility tree.
    if (width === 390) {
      await page.keyboard.press("Escape")
      await expect(page.locator('[data-slot="page-view-picker"]')).toBeFocused()
    }
    await expect(section(page, "Source")).toContainText("Docker Hub")
  })
}

test("built here and untagged say so where the registry would be", async ({ page }) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })

  await page.goto(`/docker/images/${ACME}`)
  await expect(identity(page).getByText("Built here")).toBeVisible()
  await expect(section(page, "Source")).toContainText("None: built on this server")
  await expect(
    section(page, "Source").getByRole("button", { name: /^Check .* again$/ }),
  ).toHaveCount(0)

  // An image with no name is called by its id, and says what it is as its state.
  await page.goto(`/docker/images/${UNTAGGED}`)
  await expect(identity(page).getByText("cdcdcdcdcdcd", { exact: true })).toBeVisible()
  await expect(identity(page).getByText("Untagged", { exact: true })).toBeVisible()
  await expect(section(page, "Source")).toContainText("None: a rebuild or a pull took its name")
  await expect(page.locator("[data-slot=image-unused]")).toContainText("Nothing uses it.")
})

test("a history Docker could not read says so, with a retry", async ({ page }) => {
  await mockImages(page)
  const detail = {
    ...imageDetail(IMAGES[0].id),
    id: `sha256:${hex("92")}`,
    layers: [],
    historyError: "Error response from daemon: layer does not exist",
  }
  const asked = await mockOne(page, detail)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${hex("92")}?tab=layers`)

  await expect(page.getByText("Docker could not read its history")).toBeVisible()
  await expect(page.getByText("layer does not exist")).toBeVisible()
  await expect(page.getByText("No build history")).toHaveCount(0)
  const before = asked.length
  await page.getByRole("button", { name: "Retry" }).click()
  await expect.poll(() => asked.length).toBeGreaterThan(before)
  // The Overview leaves out what it cannot say.
  await page.getByRole("tab", { name: "Overview" }).click()
  await expect(page.getByRole("heading", { name: "Largest layers" })).toHaveCount(0)
})

test("an image that is not there says so, with the way back", async ({ page }) => {
  await mockImages(page)
  await page.route(`**/api/v1/docker/images/sha256%3A${hex("00")}`, (route) =>
    json(
      route,
      { error: { code: "not_found", message: "Docker does not have that object." } },
      404,
    ),
  )
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/images/${hex("00")}`)
  await expect(page.getByText("That image is not on this server")).toBeVisible()
  await expect(page.getByText("Docker does not have that object")).toHaveCount(0)
  await page.getByRole("link", { name: "Back to the images" }).click()
  await expect(page).toHaveURL(/\/docker\/images$/)
})

test("on a phone each view is one pane, and a step opens as a page with the way back", async ({
  page,
}) => {
  test.setTimeout(90_000)
  await mockImages(page)
  await page.setViewportSize({ width: 390, height: 844 })
  for (const tab of ["", "?tab=layers", "?tab=configuration"]) {
    await page.goto(`/docker/images/${NGINX}${tab}`)
    await expect(identity(page).getByText("nginx:1.27-alpine")).toBeVisible()
    if (!tab) {
      await expect(page.getByText("Update available", { exact: true })).toHaveCount(1)
      await expect(identity(page).getByRole("button", { name: "Pull", exact: true })).toBeVisible()
      const source = section(page, "Source")
      await expect(source.getByRole("button", { name: "Check Docker Hub again" })).toBeVisible()
      await expect(source.locator("time")).toBeVisible()
      await expect(source).toContainText("1.27-alpine moves")
      const users = page.getByRole("region", { name: "Containers made from it" })
      await expect(users.getByRole("link", { name: /^Open (web|docs)$/ })).toHaveCount(2)
    }
    await expect(page.locator("[data-slot=page-view-picker]")).toContainText(
      tab.includes("layers")
        ? "Layers"
        : tab.includes("configuration")
          ? "Configuration"
          : "Overview",
    )
    await page.waitForLoadState("networkidle")
    expect(await sideways(page), `${tab || "overview"} overflows`).toBeLessThanOrEqual(1)
  }
  await expect(page.getByRole("link", { name: "Images" }).first()).toBeVisible()

  await page.goto(`/docker/images/${NGINX}?tab=layers`)
  // The list alone, its rows one line.
  await expect(steps(page)).toHaveCount(5)
  await expect(stepPane(page)).toBeHidden()
  const first = steps(page).first().getByRole("button")
  // Model a same-document visit so browser Back has a real previous entry.
  await page.evaluate(() => history.pushState(null, "", "#in-place"))
  await first.press("Enter")
  await expect(page.getByRole("button", { name: "Back to the steps" })).toBeFocused()
  await expect(stepPane(page)).toBeVisible()
  await expect(stepPane(page)).toContainText("Step 1")
  await expect(page.locator("[data-slot=image-steps]")).toBeHidden()
  expect(await sideways(page)).toBeLessThanOrEqual(1)
  await page.getByRole("button", { name: "Back to the steps" }).click()
  await expect(first).toBeFocused()
  for (const row of [first, steps(page).nth(2).getByRole("button")]) {
    await row.press("Enter")
    await expect(page.getByRole("button", { name: "Back to the steps" })).toBeFocused()
    await page.evaluate(() => history.back())
    await expect(row).toBeFocused()
    await expect(page).toHaveURL(/#in-place$/)
  }
  await first.click()
  await page.getByLabel("Filter the steps").fill("nothing matches")
  await expect(page.getByText(/No step matches/)).toBeVisible()
  await page.getByRole("button", { name: "Clear the step filter" }).click()
  await expect(page.locator("[data-slot=image-steps]")).toBeVisible()
  await expect(stepPane(page)).toBeHidden()
})

test.describe("on a touch phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("Tag and short project names each have a full touch target", async ({ page }) => {
    await mockImages(page)
    await page.goto(`/docker/images/${NGINX}`)
    const tag = page.getByRole("button", { name: "Tag", exact: true })
    const users = page.getByRole("region", { name: "Containers made from it" })
    await expectPressBox(users.getByRole("link", { name: "site", exact: true }).first())
    await expectPressBox(tag)
    await tag.tap()
    await expect(page.getByRole("dialog", { name: "What is Moving tag?" })).toBeVisible()
  })

  test("long repositories and volume paths fit their reading panes", async ({ page }) => {
    await mockImages(page)
    const repository = "team/" + "service".repeat(15)
    const tag = `registry.intranet.example.test/${repository}:stable`
    const volume = "/" + "directory".repeat(17)
    const detail = { ...imageDetail(IMAGES[0].id), repoTags: [tag] }
    await mockOne(page, detail)
    const raw = imageRaw(IMAGES[0].id)
    await page.route("**/api/v1/docker/images/*/raw", (route) =>
      json(route, {
        ...raw,
        Config: { ...raw.Config, Volumes: { [volume]: {} } },
      }),
    )
    await page.goto(`/docker/images/${NGINX}`)
    const repo = section(page, "Source").getByText(repository, { exact: true })
    const overview = page.getByRole("tabpanel")
    await expect(repo).toBeVisible()
    expect(await overview.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    expect(await repo.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.goto(`/docker/images/${NGINX}?tab=configuration`)
    await expect(section(page, "Runs")).toContainText(volume)
    const column = page.locator("[data-slot=image-configuration] [data-slot=settings-column]")
    expect(
      await column.evaluate((el) => el.parentElement!.scrollWidth - el.parentElement!.clientWidth),
    ).toBeLessThanOrEqual(1)

    const show = section(page, "Labels").getByRole("button", { name: "Show 1 label" })
    await show.tap()
    const labels = page.getByRole("dialog", { name: "Labels", exact: true })
    await expectPhoneScreen(labels, "task", 390, 844)
    await expect(labels.getByRole("list")).toContainText("NGINX Docker Maintainers")
    const back = await expectPhoneBack(labels, "Close")
    await back.tap()
    await expect(show).toBeFocused()
  })
})

for (const width of [768, 1024, 1280, 1720]) {
  test(`an image's page does not scroll sideways at ${width}px`, async ({ page }) => {
    await mockImages(page)
    await page.setViewportSize({ width, height: 900 })
    for (const tab of ["", "?tab=layers"]) {
      await page.goto(`/docker/images/${hex("bc")}${tab}`)
      await expect(identity(page).getByText("n8nio/n8n:1.64.3")).toBeVisible()
      await page.waitForLoadState("networkidle")
      expect(await sideways(page)).toBeLessThanOrEqual(1)
    }
  })
}

test("the workbenches have no extra frame and expand in Focus", async ({ page }) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  for (const [tab, slot] of [
    ["layers", "image-layers"],
    ["configuration", "image-configuration"],
  ]) {
    await page.goto(`/docker/images/${NGINX}?tab=${tab}`)
    const view = page.locator(`[data-slot=${slot}]`)
    await expect(view).toBeVisible()
    const frame = await view.evaluate((el) => {
      const style = getComputedStyle(el)
      return [style.borderTopWidth, style.borderLeftWidth, style.borderRadius]
    })
    expect(frame, slot).toEqual(["0px", "0px", "0px"])
    await expectToolFrame(page, view, { group: tab === "layers" })
  }
})
