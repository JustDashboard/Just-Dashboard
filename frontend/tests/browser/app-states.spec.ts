import { expect, test, type Page, type Route } from "@playwright/test"
import { DOCKER_CONTAINERS, DOCKER_DISK } from "./docker-fixture"
import { expectSaved, mockProject, saveSettings, user } from "./deploy-fixture"

/**
 * What the app says when it has nothing to show: an address nothing answers, a
 * render that threw above the shell, and a read that failed, which must not
 * read as "there are none". Also the tab's title, which names the page.
 */

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
}

const refused = { error: { code: "internal", message: "The read was refused" } }

/** A signed-in shell over an API with nothing in it; later routes win over this one. */
async function mockShell(page: Page, session: unknown = user) {
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (path === "/auth/session") return json(route, session)
    if (path === "/docker/ping") return json(route, { available: true, serverVersion: "27.0.0" })
    return json(route, [])
  })
}

/** Anything the content security policy refuses, which is any script without the nonce. */
function policyViolations(page: Page) {
  const violations: string[] = []
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) violations.push(message.text())
  })
  return violations
}

test.describe("an address nothing answers", () => {
  test("keeps the shell and has a way back", async ({ page }) => {
    await mockShell(page)
    await page.goto("/no-such-page")
    await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeAttached()
    await expect(page.locator('[data-slot="empty-state"]')).toContainText("Page not found")
    await expect(
      page.getByRole("complementary").or(page.locator('[data-slot="sidebar"]')).first(),
    ).toBeVisible()
    await page.getByRole("link", { name: "Back to the Overview" }).click()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByText("Page not found")).toHaveCount(0)
  })

  test("sends someone signed out to sign in", async ({ page }) => {
    await page.route("**/api/v1/**", (route) =>
      json(route, { error: { code: "unauthenticated", message: "Sign in" } }, 401),
    )
    await page.goto("/no-such-page")
    await expect(page).toHaveURL(/\/login/)
  })

  test("outside the shell, the root page has its own heading and link", async ({ page }) => {
    await mockShell(page)
    const violations = policyViolations(page)
    await page.goto("/_not-found")
    await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible()
    await expect(page.getByRole("link")).toHaveCount(1)
    await expect(page.getByRole("link", { name: "Back to the Overview" })).toHaveAttribute(
      "href",
      "/",
    )
    await expect(page).toHaveTitle("Page not found · Just Dashboard")
    expect(violations).toEqual([])
  })
})

test("a failed page keeps the shell and can retry its read", async ({ page }) => {
  await mockShell(page)
  let broken = true
  await page.route("**/api/v1/account/sessions", (route) =>
    json(route, broken ? { malformed: true } : []),
  )
  await page.goto("/account/sessions")
  await expect(
    page.getByRole("heading", { name: "The dashboard couldn’t display this page" }),
  ).toBeVisible()
  await expect(page.locator("[data-slot=standalone-state]")).toHaveCount(0)
  broken = false
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByText("Signed in nowhere else.")).toBeVisible()
})

async function openBrokenEditor(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockShell(page)
  const content = "# Project notes\n"
  await page.route("**/api/v1/files/read?**", (route) =>
    json(route, {
      path: "/README.md",
      content,
      size: content.length,
      language: "markdown",
      binary: false,
      modeOctal: "0644",
    }),
  )
  // An entry the explorer cannot render takes the editor's own Back with it.
  let directory: string | null = null
  await page.route("**/api/v1/files/list?**", (route) => {
    directory = new URL(route.request().url()).searchParams.get("path")
    return json(route, { entries: [null] })
  })
  await page.goto("/files/editor?path=%2FREADME.md")
  await expect.poll(() => directory).toBe("/")
  await expect(
    page.getByRole("heading", { name: "The dashboard couldn’t display this page" }),
  ).toBeVisible()
  await expect(page.locator("[data-slot=tab-bar]")).toHaveCount(0)
}

test("a full-screen editor that throws leaves a phone a way back", async ({ page }) => {
  await openBrokenEditor(page)
  const back = page.getByRole("main").getByRole("link", { name: "Overview", exact: true })
  await expect(back).toBeInViewport()
  await back.click()
  await expect(page).toHaveURL(/\/$/)
})

test("Try again reads the failed directory again and restores the editor", async ({ page }) => {
  await openBrokenEditor(page)
  await page.route("**/api/v1/files/list?**", (route) =>
    json(route, {
      path: "/",
      parent: "/",
      roots: ["/"],
      entries: [{ path: "/README.md", name: "README.md", isDir: false, isSymlink: false }],
    }),
  )
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.locator('[data-entry-path="/README.md"]')).toBeAttached()
  await expect(page.getByRole("button", { name: "Back to Files" })).toBeInViewport()
  await expect(page.locator(".monaco-editor")).toContainText("Project notes", { timeout: 20_000 })
})

test.describe("a render that throws above the shell", () => {
  test("the dashboard's layout falls to the root error page", async ({ page }) => {
    // `can` reads this as a list from inside the rail, in the layout that
    // `(dashboard)/error.tsx` cannot catch.
    await mockShell(page, { ...user, capabilities: 5 })
    const violations = policyViolations(page)
    await page.goto("/")
    await expect(
      page.getByRole("heading", { level: 1, name: "The dashboard couldn’t display this page" }),
    ).toBeVisible()
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible()
    await expect(page.getByRole("link", { name: "Back to the Overview" })).toHaveAttribute(
      "href",
      "/",
    )
    expect(violations).toEqual([])
  })

  test("the root layout falls to the global error page, under the policy", async ({ page }) => {
    // The provider in the root layout subscribes to this event in an effect.
    await page.addInitScript(() => {
      const add = window.addEventListener
      window.addEventListener = function (this: Window, ...args: Parameters<typeof add>) {
        if (args[0] === "jd:authentication-lost") throw new Error("Fixture: the layout threw")
        return add.apply(this, args)
      } as typeof add
    })
    await mockShell(page)
    const violations = policyViolations(page)
    await page.goto("/")
    await expect(
      page.getByRole("heading", { level: 1, name: "The dashboard couldn’t display this page" }),
    ).toBeVisible()
    await expect(page.getByText("Fixture: the layout threw")).toBeVisible()
    await expect(page.locator("html")).toHaveClass(/dark/)
    await expect(page).toHaveTitle("Something went wrong · Just Dashboard")
    // The stylesheet came with it: the page is on the product's dark ground.
    const ground = await page
      .locator('[data-slot="standalone-state"]')
      .evaluate((node) => getComputedStyle(node).backgroundColor)
    expect(ground).not.toBe("rgba(0, 0, 0, 0)")
    await expect(page.getByRole("button", { name: "Try again" })).toBeEnabled()
    expect(violations).toEqual([])
  })
})

test.describe("the tab's title", () => {
  test("names the page, and follows the reader between pages", async ({ page }) => {
    await mockShell(page)
    await page.goto("/account")
    await expect(page).toHaveTitle("Profile · Just Dashboard")
    await page.goto("/files")
    await expect(page).toHaveTitle("Files · Just Dashboard")
  })

  test("the sign-in page says what it is before the product's name", async ({ page }) => {
    await page.route("**/api/v1/**", (route) =>
      json(route, { error: { code: "unauthenticated", message: "Sign in" } }, 401),
    )
    await page.goto("/login")
    await expect(page).toHaveTitle("Sign in · Just Dashboard")
  })

  test("changes on a client navigation and on going back", async ({ page }) => {
    await mockShell(page)
    await page.goto("/account")
    await expect(page).toHaveTitle("Profile · Just Dashboard")
    await page.getByRole("link", { name: "Sessions" }).first().click()
    await expect(page).toHaveURL(/\/account\/sessions$/)
    await expect(page).toHaveTitle("Sessions · Just Dashboard")
    await page.goBack()
    await expect(page).toHaveTitle("Profile · Just Dashboard")
  })

  test("a detail page leads with its item, and an unknown address says so", async ({ page }) => {
    await mockProject(page)
    // Every page of every project read "Deployments": two projects' tabs, and
    // a project's Logs and its Runtime, could not be told apart.
    await page.goto("/deploy/7/logs")
    await expect(page).toHaveTitle("api-production · Logs · Deployments · Just Dashboard")
    await page.getByRole("link", { name: "Runtime", exact: true }).first().click()
    await expect(page).toHaveURL(/\/deploy\/7\/runtime$/)
    await expect(page).toHaveTitle("api-production · Runtime · Deployments · Just Dashboard")
    // Leaving the project takes its name out of the tab with it.
    await page.goto("/files")
    await expect(page).toHaveTitle("Files · Just Dashboard")
    await page.goto("/no-such-page")
    await expect(page).toHaveTitle("Page not found · Just Dashboard")
  })
})

test.describe("the UI face", () => {
  test("only the Latin upright is preloaded, and the italic is a face of its own when it is drawn", async ({
    page,
  }) => {
    await page.route("**/api/v1/**", (route) =>
      json(route, { error: { code: "unauthenticated", message: "Sign in" } }, 401),
    )
    const response = await page.goto("/login")
    // Most screens never draw an italic: it is fetched when italic text first
    // appears, not ahead of the page's JavaScript.
    const preloaded = response?.headers()["link"] ?? ""
    expect(preloaded).toContain("Inter_latin")
    expect(preloaded).not.toMatch(/italic/i)
    expect(preloaded.match(/\.woff2/g)).toHaveLength(1)
    // The page's stack must name a family that has the italic before the one
    // that has only the upright, or the browser slants the upright instead.
    const face = await page.evaluate(async () => {
      const bare = (name: string) => name.trim().replace(/^["']|["']$/g, "")
      await document.fonts.ready
      const faces = (family: string) =>
        [...document.fonts].filter((entry) => bare(entry.family) === family)
      const named = getComputedStyle(document.body).fontFamily.split(",").map(bare)
      const italics = faces("Inter Glyphs").filter((entry) => entry.style === "italic")
      const before = italics.map((entry) => entry.status)
      const loaded = await document.fonts.load('italic 16px "Inter Glyphs"', "Aa")
      return {
        glyphs: named.indexOf("Inter Glyphs"),
        upright: named.findIndex((name) =>
          faces(name).some((entry) => entry.style === "normal" && name !== "Inter Glyphs"),
        ),
        before: [...new Set(before)],
        loaded: loaded.map((entry) => [entry.style, entry.status]),
      }
    })
    expect(face.glyphs).toBeGreaterThanOrEqual(0)
    expect(face.upright).toBeGreaterThan(face.glyphs)
    expect(face.before).toEqual(["unloaded"])
    expect(face.loaded).toEqual([["italic", "loaded"]])
  })
})

test.describe("a read that failed is not an empty list", () => {
  test("Docker cleanup says the preview failed, not that nothing is selected", async ({ page }) => {
    await mockShell(page)
    await page.route("**/api/v1/docker/containers/", (route) => json(route, DOCKER_CONTAINERS))
    // The panel is offered only when there is a gigabyte worth reclaiming.
    await page.route("**/api/v1/docker/disk-usage", (route) =>
      json(route, {
        ...DOCKER_DISK,
        buildCache: { ...DOCKER_DISK.buildCache, reclaimable: 2 * 1024 ** 3 },
      }),
    )
    let failing = true
    await page.route("**/api/v1/docker/cleanup/preview", (route) =>
      failing
        ? json(route, refused, 500)
        : json(route, {
            categories: [
              {
                key: "build-cache",
                label: "Build cache",
                items: 48,
                reclaimable: 2 * 1024 ** 3,
                recommended: true,
                destroys: false,
                cost: "The next build recreates its cache",
                examples: [],
              },
            ],
          }),
    )
    await page.goto("/docker")
    const panel = page.getByRole("region", { name: "Docker cleanup" })
    await expect(panel.getByRole("alert")).toContainText("The read was refused")
    await expect(panel.getByText("Nothing selected.")).toHaveCount(0)
    await expect(panel.getByRole("button", { name: "Reclaim" })).toHaveCount(0)

    failing = false
    await panel.getByRole("button", { name: "Try again" }).click()
    await expect(panel.getByRole("alert")).toHaveCount(0)
    await expect(panel.getByRole("button", { name: /Reclaim/ })).toBeEnabled()
  })

  test("Passkeys says the list could not be read, not that there are none", async ({ page }) => {
    await mockShell(page)
    await page.route("**/api/v1/account/passkeys", (route) => json(route, refused, 500))
    await page.goto("/account/security")
    const section = page.locator("section, div").filter({ hasText: "In place of the password" })
    await expect(page.getByText("could not read")).toBeVisible()
    await expect(page.getByRole("alert").filter({ hasText: "The read was refused" })).toBeVisible()
    await expect(section.getByText("none", { exact: true })).toHaveCount(0)
  })

  test("the archive confirmation names what it could not read", async ({ page }) => {
    await mockProject(page)
    for (const part of ["environments/12/triggers", "environments/12/schedules", "previews"]) {
      await page.route(`**/api/v1/deploy/7/${part}`, (route) => json(route, refused, 500))
    }
    await page.goto("/deploy/7/settings/danger")
    await page.getByRole("button", { name: "Archive", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "Archive api-production" })
    await expect(dialog).toContainText("Could not read")
    await expect(dialog).toContainText("webhooks · schedules · previews")
    await expect(dialog).not.toContainText("nothing is automatic")
  })
})

test.describe("an answer that is not a failure", () => {
  const refusal = (code: string, message: string) => JSON.stringify({ error: { code, message } })

  test("an old link to a project that is gone reads as a sentence, not as a red box", async ({
    page,
  }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/1?log=false", (route) =>
      route.fulfill({
        status: 404,
        contentType: "application/json",
        body: refusal("not_found", "not found"),
      }),
    )
    await page.goto("/deploy/1")
    const box = page.locator('[data-slot="error-state"]')
    await expect(box).toHaveAttribute("data-kind", "missing")
    // The API's two lower-case words were the page's headline.
    await expect(box.getByText("Not found", { exact: true })).toBeVisible()
    await expect(box).toHaveRole("status")
    const explanation = box.getByText("It may have been removed or renamed.")
    await expect(explanation).toBeVisible()
    const mark = (await box.locator("p svg").boundingBox())!
    expect((await explanation.boundingBox())!.x).toBeCloseTo(mark.x, 0)
    await expect(box).not.toHaveClass(/border-rule-|bg-wash-/)
    await expect(box.locator("p svg.message-mark.text-muted-foreground")).toHaveCount(1)
    await expect(
      page.getByRole("main").getByRole("link", { name: "Projects", exact: true }),
    ).toBeVisible()
  })

  test("a server that asked for a pause offers Try again, and the page comes back by itself", async ({
    page,
  }) => {
    await mockProject(page)
    let paused = true
    await page.route("**/api/v1/deploy/7?log=false", (route) =>
      paused
        ? route.fulfill({
            status: 429,
            headers: { "Retry-After": "1" },
            contentType: "application/json",
            body: refusal("rate_limited", "too many requests, slow down"),
          })
        : route.fallback(),
    )
    await page.goto("/deploy/7")
    const box = page.locator('[data-slot="error-state"]')
    await expect(box).toHaveAttribute("data-kind", "throttled")
    // The headline names what could not be read; the server's own words follow it.
    await expect(box).toContainText("Too many requests, slow down")
    await expect(box).toContainText(/Retrying in \d+ seconds?\./)
    await expect(box).not.toHaveClass(/border-rule-|bg-wash-/)
    await expect(box.locator("p svg.message-mark.text-muted-foreground")).toHaveCount(1)
    await expect(box.getByRole("button", { name: "Try again" })).toBeVisible()
    // Nobody presses it: the wait the server named ends and the read is made again.
    paused = false
    await expect(page.locator('[data-slot="project-header"]')).toBeVisible({ timeout: 15_000 })
    await expect(box).toHaveCount(0)
  })

  test("Try again pressed during the pause waits for it, rather than asking at once", async ({
    page,
  }) => {
    await mockProject(page)
    let paused = true
    // When each read of the project was made, and when the last pause was asked for.
    const reads: number[] = []
    let pausedAt = 0
    await page.route("**/api/v1/deploy/7?log=false", (route) => {
      reads.push(Date.now())
      if (!paused) return route.fallback()
      pausedAt = Date.now()
      return route.fulfill({
        status: 429,
        // Long enough that the press lands inside the pause on a busy machine.
        headers: { "Retry-After": "6" },
        contentType: "application/json",
        body: refusal("rate_limited", "too many requests, slow down"),
      })
    })
    await page.goto("/deploy/7")
    const box = page.locator('[data-slot="error-state"]')
    await expect(box).toHaveAttribute("data-kind", "throttled")
    const asked = reads.length
    paused = false

    // Pressed at once, it is pending, and the read waits for the pause to end:
    // it asked straight away, cut the poller's wait short, and was the request
    // the limiter counted against the page.
    const again = box.getByRole("button", { name: "Try again" })
    await again.click()
    await expect(again).toHaveAttribute("aria-busy", "true")
    await expect(page.locator('[data-slot="project-header"]')).toBeVisible({ timeout: 25_000 })
    const next = reads.slice(asked)
    expect(next.length).toBeGreaterThan(0)
    expect(next[0] - pausedAt).toBeGreaterThanOrEqual(6_000)
  })
})

test.describe("a saved domain's password", () => {
  test("is never written to the tab's storage, and still reaches the server", async ({ page }) => {
    const mock = await mockProject(page)
    mock.configuration().domains[0].protection = { username: "team", hash: "fixture-sealed" }
    const puts: Record<string, unknown>[] = []
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() === "PUT") puts.push(route.request().postDataJSON())
      await route.fallback()
    })
    await page.goto("/deploy/7/settings/domains")
    // The sign-in's fields are a layer the row's fact opens.
    const signIn = page.getByRole("button", { name: /^Password · .* on api\.example\.test$/ })
    await signIn.click()

    const secret = "visitor-private-value"
    await page.locator("#domain-password-0").fill(secret)
    await expect(page.locator("#domain-password-0")).toHaveValue(secret)
    await page.locator("#domain-user-0").fill("team-two")
    const stored = () =>
      page.evaluate(
        () => JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage }),
      )
    expect(await stored()).toContain("team-two")
    expect(await stored()).not.toContain(secret)

    // A password alone is an edit worth saving, though the draft does not hold it.
    await page.locator("#domain-user-0").fill("team")
    await saveSettings(page)
    await expectSaved(page)
    await expect.poll(() => puts.length).toBe(1)
    expect(puts[0].domains).toEqual([
      expect.objectContaining({
        protection: { username: "team", hash: "fixture-sealed", password: secret },
      }),
    ])
    // The press on Save closed the layer; open again, it holds no password.
    await signIn.click()
    await expect(page.locator("#domain-password-0")).toHaveValue("")
    expect(await stored()).not.toContain(secret)
  })

  test("a draft an older version left is dropped on arrival, and the one typed since is kept", async ({
    page,
  }) => {
    const mock = await mockProject(page)
    mock.configuration().domains[0].protection = { username: "team", hash: "fixture-sealed" }
    await page.goto("/deploy/7/settings/domains")
    const signIn = page.getByRole("button", { name: /^Password · .* on api\.example\.test$/ })
    await signIn.click()
    await page.locator("#domain-user-0").fill("team-two")
    // Older versions named drafts after what was saved. Seed those keys directly:
    // the current draft includes an environment ID and uses a different suffix.
    const left = await page.evaluate(() => {
      const domains = [{ protection: { username: "team", password: "left-over-private-value" } }]
      for (const scope of ["", ".staging", ".production.12"]) {
        const key = `deploy.7.settings.domains${scope}@1f00`
        sessionStorage.setItem(
          `jd.session.state.entry.${encodeURIComponent(key)}`,
          JSON.stringify(domains),
        )
      }
      return JSON.stringify({ ...sessionStorage })
    })
    expect(left).toContain("left-over-private-value")
    await page.reload()
    await signIn.click()
    await expect(page.locator("#domain-user-0")).toHaveValue("team-two")
    await expect
      .poll(() => page.evaluate(() => JSON.stringify({ ...sessionStorage })))
      .not.toContain("left-over-private-value")
  })
})
