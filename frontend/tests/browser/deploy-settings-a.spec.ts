import { expect, test } from "@playwright/test"
import { expectSaved, json, mockProject, saveBar, saveSettings } from "./deploy-fixture"
import { risen } from "./risen"
import { navigationButton } from "./navigation-button"

/**
 * Project settings, part A: General, Build, Runtime, Environment variables,
 * Danger zone.
 *
 * Every test registers its own `page.route` after `mockProject` so the
 * newest handler wins; where the fixture already owns a stateful mock (the
 * environment configuration, the git policy) the override captures the
 * request and calls `route.fallback()` so the fixture's own bookkeeping still
 * runs. Renaming and the dotenv import have no fixture support at all, so
 * those routes are answered directly.
 */

function overflow(page: import("@playwright/test").Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
}

// The pending-changes strip also names a changed variable in one of its own
// `<li>`s, so a bare `page.locator("li", { hasText: name })` matches it too.
// Scoping to the named list is what actually picks out the variable row.
function variableRow(page: import("@playwright/test").Page, name: string) {
  return page.getByRole("list", { name: "Environment variables" }).locator("li", { hasText: name })
}

test.describe("General settings", () => {
  test("the settings address opens this project's General form once at either width", async ({
    page,
  }) => {
    await mockProject(page)
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 })
      await page.goto("/deploy/7/settings")
      await expect(page).toHaveURL(/\/deploy\/7\/settings\/general$/)
      const name = page.getByRole("form", { name: "Project name" })
      await expect(name).toBeVisible()
      await expect(page.getByRole("form", { name: "Source" })).toContainText("/srv/api-production")
      await name.getByLabel("Project name").fill("test-settings")
      const bar = saveBar(page)
      await expect(bar).toBeVisible()
      await risen(page)
      const floating = (await bar.boundingBox())!
      if (width === 1440) {
        const column = (await page.locator("[data-slot=settings-column]").boundingBox())!
        expect(column.width).toBeLessThanOrEqual(768)
        expect(
          Math.abs(floating.x + floating.width / 2 - (column.x + column.width / 2)),
        ).toBeLessThanOrEqual(2)
      } else {
        const last = page.getByRole("switch", { name: /GitHub commit status/ })
        await last.evaluate((control) =>
          control.scrollIntoView({ block: "start", behavior: "instant" }),
        )
        await expect(last).toBeInViewport({ ratio: 1 })
        expect(
          await last.evaluate((control) => control.getBoundingClientRect().bottom),
        ).toBeLessThanOrEqual(floating.y)
      }
      await bar.getByRole("button", { name: "Discard", exact: true }).click()
      await expect(bar).toHaveCount(0)
    }
  })

  test("shows source facts and saves a new project name", async ({ page }) => {
    const renames: unknown[] = []
    await mockProject(page)
    await page.route("**/api/v1/deploy/7", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback()
      const body = route.request().postDataJSON()
      renames.push(body)
      await json(route, { name: body.name })
    })

    await page.goto("/deploy/7/settings/general")
    // The facts the old Project card repeated sit beside what sets them: the
    // checkout and the repository on the Source head, which links to the
    // repository's own page.
    const source = page.getByRole("form", { name: "Source" })
    await expect(source.getByText("/srv/api-production")).toBeVisible()
    await expect(source.getByRole("link", { name: "acme/api" })).toHaveAttribute(
      "href",
      "https://github.com/acme/api",
    )
    await expect(page.getByRole("heading", { name: "Name", exact: true })).toBeVisible()

    await page.setViewportSize({ width: 1280, height: 900 })
    await page.screenshot({ path: test.info().outputPath("general-1280.png"), fullPage: true })

    const nameCard = page.getByRole("form", { name: "Project name" })
    await nameCard.getByLabel("Project name").fill("api-production-2")
    // The limit is counted inside the field, and the head says there is an
    // edit to save before Save is pressed.
    await expect(nameCard.getByText("16/64", { exact: true })).toBeVisible()
    await expect(nameCard.getByText("Unsaved changes", { exact: true })).toBeVisible()
    await saveSettings(page)
    await expectSaved(page)
    expect(renames.at(-1)).toEqual({ name: "api-production-2" })

    await page.setViewportSize({ width: 390, height: 844 })
    expect(await overflow(page)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: test.info().outputPath("general-390.png"), fullPage: true })
  })

  test("renaming to a name already in use shows a field error", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback()
      await route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "name_taken", message: "That name is taken." } }),
      })
    })

    await page.goto("/deploy/7/settings/general")
    const nameCard = page.getByRole("form", { name: "Project name" })
    await nameCard.getByLabel("Project name").fill("payments-api")
    await saveSettings(page)
    await expect(page.getByText("That name is already used by another project")).toBeVisible()
  })

  test("saves a manual-only deployment policy with path filters and commit statuses off", async ({
    page,
  }) => {
    const fixture = await mockProject(page)
    await page.goto("/deploy/7/settings/general")

    const gitCard = page.getByRole("form", { name: "Automatic deployment" })
    // The watch is said in the line under the title — the branch, how often
    // it is read, what a push does — so the switch needs no sentence
    // repeating it, and no picture draws it.
    const facts = gitCard.locator("[data-slot=setting]").first()
    await expect(facts).toContainText("main · every 5 s · deploys each matching commit")
    await expect(
      gitCard.getByRole("list", { name: "How a push reaches a deployment" }),
    ).toHaveCount(0)
    await expect(gitCard.getByText(/deploy automatically\./)).toHaveCount(0)

    await gitCard.getByLabel("Include paths").fill("services/api/**")
    await gitCard.getByLabel("Exclude paths").fill("docs/**")
    await gitCard.getByRole("switch", { name: /GitHub commit status/ }).click()
    await gitCard.getByRole("switch", { name: /^Deploy automatically/ }).click()
    // The path filters only govern automatic deployments, so they fold away
    // under the switch that turns those off — and are still saved.
    await expect(gitCard.getByLabel("Include paths")).toHaveCount(0)
    await saveSettings(page)

    await expectSaved(page)
    await expect(facts).toContainText("deploys only when you press Deploy")
    await expect(gitCard.getByText("Manual", { exact: true })).toBeVisible()
    // What was saved is what the form holds: nothing left over to save.
    await expect(gitCard.getByText("Unsaved changes", { exact: true })).toHaveCount(0)

    const policy = fixture.gitPolicy()
    expect(policy.automatic).toBe(false)
    expect(policy.commitStatuses).toBe(false)
    expect(policy.watchInclude).toEqual(["services/api/**"])
    expect(policy.watchExclude).toEqual(["docs/**"])
  })

  test("names the host commit statuses go to, and says what it refused", async ({ page }) => {
    await mockProject(page)
    const now = Date.now()
    const readings = [
      {
        provider: "gitlab",
        product: "gitlab",
        host: "gitlab.example.test",
        repository: "platform/shop",
        context: "just-dashboard/production",
        ready: false,
        reason:
          "Save a provider token for gitlab.example.test under Deployments → Credentials to report here.",
      },
      {
        provider: "gitlab",
        product: "gitlab",
        host: "gitlab.example.test",
        repository: "platform/shop",
        context: "just-dashboard/production",
        credential: "gitlab-ci",
        ready: true,
        lastStatus: {
          provider: "gitlab",
          state: "success",
          revision: "9f3c2a1d".padEnd(40, "0"),
          ok: false,
          message:
            "the token may not write here (403): it needs the api scope and at least the Developer role",
          at: new Date(now - 60_000).toISOString(),
        },
      },
      {
        provider: "gitea",
        product: "forgejo",
        host: "git.example.test",
        repository: "acme/shop",
        context: "just-dashboard/production",
        credential: "forgejo-ci",
        ready: true,
        lastStatus: {
          provider: "gitea",
          state: "success",
          revision: "9f3c2a1d".padEnd(40, "0"),
          ok: true,
          at: new Date(now - 5 * 60_000).toISOString(),
        },
      },
    ]
    let reading = readings[0]
    await page.route("**/api/v1/deploy/7/environments/12/git-watch", (route) =>
      json(route, {
        automatic: true,
        branch: "main",
        status: "watching",
        intervalSeconds: 5,
        policy: {
          automatic: true,
          commitStatuses: true,
          watchInclude: [],
          watchExclude: [],
          revision: 1,
        },
        commitStatus: reading,
      }),
    )
    await page.goto("/deploy/7/settings/general")
    const gitCard = page.getByRole("form", { name: "Automatic deployment" })

    // No token for the host: the switch is named for GitLab, and the line
    // under it says what to save and where.
    await expect(gitCard.getByRole("switch", { name: /GitLab commit status/ })).toBeVisible()
    const missing = gitCard.getByText(/Save a provider token for/)
    await expect(missing).toContainText("gitlab.example.test")
    await expect(missing.getByRole("link", { name: "Credentials" })).toHaveAttribute(
      "href",
      "/deploy/credentials",
    )

    // The host refused the last status: its reason, in full.
    reading = readings[1]
    await page.reload()
    await expect(
      gitCard.getByText(
        "GitLab refused the last status from gitlab-ci: the token may not write here (403)",
        { exact: false },
      ),
    ).toBeVisible()

    // Forgejo took it: one quiet line, the outcome and the token it used.
    reading = readings[2]
    await page.reload()
    await expect(gitCard.getByRole("switch", { name: /Forgejo commit status/ })).toBeVisible()
    const reported = gitCard.getByText(/^Reported 5m/)
    await expect(reported).toContainText("succeeded on")
    await expect(reported).toContainText("9f3c2a1")
    await expect(reported).toContainText("with forgejo-ci")
  })

  test("says what the last check decided under the head, not in it", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/git-watch", (route) =>
      json(route, {
        automatic: true,
        branch: "main",
        status: "watching",
        intervalSeconds: 5,
        checkedAt: new Date().toISOString(),
        reason: "already_attempted",
        policy: {
          automatic: true,
          commitStatuses: true,
          watchInclude: [],
          watchExclude: [],
          revision: 1,
        },
      }),
    )
    await page.goto("/deploy/7/settings/general")

    const gitCard = page.getByRole("form", { name: "Automatic deployment" })
    // When the watch last looked is part of the line under the title.
    await expect(gitCard.locator("[data-slot=setting]").first()).toContainText(/· checked /)
    // The sentence sat in the head's status slot, which sets no size, and
    // rendered at 16px — louder than the section's own title. It is 13px
    // now, beside the decision's status.
    const sentence = gitCard.getByText(
      "This commit already has a deployment run. Use Retry if it failed.",
    )
    await expect(sentence).toBeVisible()
    expect(await sentence.evaluate((node) => getComputedStyle(node).fontSize)).toBe("13px")
    await expect(gitCard.getByText("Already deployed", { exact: true })).toBeVisible()
    await expect(gitCard.getByText("Automatic", { exact: true })).toBeVisible()
  })

  test("a read-only role sees no save buttons", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/auth/session", (route) =>
      json(route, {
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read"],
      }),
    )
    await page.goto("/deploy/7/settings/general")
    await expect(
      page.getByRole("heading", { name: "Automatic deployment", exact: true }),
    ).toBeVisible()
    await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0)
  })
})

test.describe("Build settings", () => {
  test("rewrites build and start commands for the chosen package manager, keeping dependencies", async ({
    page,
  }) => {
    const writes: Array<Record<string, unknown>> = []
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() === "PUT")
        writes.push(route.request().postDataJSON() as Record<string, unknown>)
      await route.fallback()
    })

    await page.goto("/deploy/7/settings/build")
    const buildCard = page.getByRole("form", { name: "Build" })

    // Every recipe the backend builds is offered — the select this replaced
    // had three of eight — and the saved one is the lit card: fifteen
    // recipes, a Dockerfile, a static site and Railpack.
    const builder = buildCard.getByRole("group", { name: "Builder" })
    await expect(builder.getByRole("button")).toHaveCount(18)
    await expect(builder.getByRole("button", { name: /^Node\.js/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    // No row of figures over the form: the sections' heads say what it is.
    await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)

    await buildCard.getByLabel("Build command").fill("bun run build")
    await buildCard.getByLabel("Start command").fill("bun run start")
    await buildCard
      .getByRole("group", { name: "Package manager" })
      .getByRole("button", { name: /^npm/ })
      .click()
    await expect(buildCard.getByLabel("Build command")).toHaveValue("npm run build")
    await expect(buildCard.getByLabel("Start command")).toHaveValue("npm run start")

    await page.setViewportSize({ width: 1280, height: 900 })
    await page.screenshot({ path: test.info().outputPath("build-1280.png"), fullPage: true })

    await saveSettings(page)
    await expectSaved(page)

    const saved = writes.at(-1) as { build: Record<string, unknown>; dependencies: unknown }
    expect(saved.build.buildCommand).toBe("npm run build")
    expect(saved.build.startCommand).toBe("npm run start")
    expect(saved.build.packageManager).toBe("npm")
    expect(saved.dependencies).toEqual([
      {
        kind: "backup",
        ownership: "linked",
        resourceKind: "backup_job",
        resourceId: "4",
        config: { requiredBeforeDeploy: true, maxAgeSeconds: 86400, requireRestoreTest: false },
      },
    ])

    await page.setViewportSize({ width: 390, height: 844 })
    await expect(builder.getByRole("button", { name: /^Node\.js/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    expect(await overflow(page)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: test.info().outputPath("build-390.png"), fullPage: true })
  })

  test("adds and saves a release task", async ({ page }) => {
    const writes: Array<Record<string, unknown>> = []
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() === "PUT")
        writes.push(route.request().postDataJSON() as Record<string, unknown>)
      await route.fallback()
    })

    await page.goto("/deploy/7/settings/build")
    const tasksCard = page.getByRole("form", { name: "Release tasks" })
    await expect(tasksCard.getByText("No release tasks configured.")).toBeVisible()
    // Where they run is drawn on the release path before any exists.
    await expect(
      tasksCard.getByRole("img", {
        name: /run in the Release stage, after Build and before Start/,
      }),
    ).toBeVisible()

    await tasksCard.getByRole("button", { name: "Add release task" }).click()
    // A new task opens its small form, takes the keyboard at its name, and
    // every field is labelled.
    const sheet = page.getByRole("dialog")
    await expect(sheet.getByLabel("Release task 1 name")).toBeFocused()
    await expect(sheet).toContainText("seconds")
    await sheet.getByLabel("Release task 1 name").fill("Migrate database")
    await sheet.getByLabel("Release task 1 command").fill("./bin/migrate")
    // Closing the form saves nothing: the task is a line on the page, and the
    // page's one Save sends it.
    await sheet.getByRole("button", { name: "Done", exact: true }).click()
    await expect(sheet).toHaveCount(0)
    expect(writes).toHaveLength(0)
    const row = tasksCard
      .getByRole("list", { name: "Release tasks, in the order they run" })
      .getByRole("listitem")
    await expect(row).toHaveCount(1)
    await expect(row).toContainText("Migrate database")
    await expect(row).toContainText("./bin/migrate")
    await expect(row).toContainText("5 min")
    await saveSettings(page)
    await expectSaved(page)

    const saved = writes.at(-1) as { build: { releaseTasks: unknown } }
    // A build that makes an image runs a new task in it, where the
    // application's toolchain is.
    expect(saved.build.releaseTasks).toEqual([
      {
        name: "Migrate database",
        command: "./bin/migrate",
        workingDirectory: "",
        timeoutSeconds: 300,
        env: [],
        runner: "image",
      },
    ])
  })

  test("a read-only role sees no save button", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/auth/session", (route) =>
      json(route, {
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read"],
      }),
    )
    await page.goto("/deploy/7/settings/build")
    await expect(page.getByRole("heading", { name: "Build", exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0)
    await expect(
      page.getByRole("group", { name: "Builder" }).getByRole("button").first(),
    ).toBeDisabled()
  })
})

test.describe("Runtime settings", () => {
  test("saves memory, CPU, process limits and the restart policy", async ({ page }) => {
    const writes: Array<Record<string, unknown>> = []
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() === "PUT")
        writes.push(route.request().postDataJSON() as Record<string, unknown>)
      await route.fallback()
    })

    await page.goto("/deploy/7/settings/runtime")
    const runtimeCard = page.getByRole("form", { name: "Runtime" })
    // The fixture's writable /data mount is what the executor refuses
    // blue/green over: the strategy and the Releases head say so before the
    // next deployment finds out, and the choice cannot be taken again.
    await expect(
      runtimeCard.getByText(
        "Blue / green and canary are unavailable: /data is writable — two releases cannot share it.",
      ),
    ).toBeVisible()
    await expect(runtimeCard.getByText("Will fail on the next deployment")).toBeVisible()
    await expect(runtimeCard.getByRole("button", { name: "Release blue / green" })).toHaveCount(0)
    await expect(runtimeCard.getByText("Current strategy, unavailable.")).toBeVisible()
    await expect(
      runtimeCard.getByText(/no downtime|answers until the new one is ready/),
    ).toHaveCount(0)
    await expect(runtimeCard.getByText(/^One replica only: \/data is writable/)).toBeVisible()

    await runtimeCard.getByLabel("Memory limit").fill("512")
    await runtimeCard.getByLabel("CPU limit").fill("1.5")
    await runtimeCard.getByLabel("Process limit").fill("256")
    await runtimeCard.getByLabel("Restart policy").click()
    await page.getByRole("option", { name: "On failure" }).click()

    await page.setViewportSize({ width: 1280, height: 900 })
    await page.screenshot({ path: test.info().outputPath("runtime-1280.png"), fullPage: true })

    await saveSettings(page)
    await expectSaved(page)

    const saved = writes.at(-1) as { runtime: Record<string, unknown> }
    expect(saved.runtime.memoryMb).toBe(512)
    expect(saved.runtime.cpus).toBe(1.5)
    expect(saved.runtime.pidsLimit).toBe(256)
    expect(saved.runtime.restartPolicy).toBe("on-failure")

    await page.setViewportSize({ width: 390, height: 844 })
    expect(await overflow(page)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: test.info().outputPath("runtime-390.png"), fullPage: true })
  })

  test("replicas are offered only to a stateless plan, and save as a count", async ({ page }) => {
    const writes: Array<Record<string, unknown>> = []
    await mockProject(page)
    const runtimeCard = page.getByRole("form", { name: "Runtime" })
    const replicas = runtimeCard.getByRole("radiogroup", { name: "Replicas" })

    // The fixture's writable /data mount is what only one container can
    // hold: one replica is all that is offered, and the reason is beside it.
    await page.goto("/deploy/7/settings/runtime")
    await expect(
      runtimeCard.getByText(
        "One replica only: /data is writable, and replicas would write to it at the same time.",
      ),
    ).toBeVisible()
    await expect(replicas.getByRole("radio", { name: "1", exact: true })).toBeEnabled()
    await expect(replicas.getByRole("radio", { name: "2", exact: true })).toBeDisabled()
    await expect(replicas.getByRole("radio", { name: "8", exact: true })).toBeDisabled()

    // Without the mount the plan is stateless, and a count is a count.
    await mockProject(page, { runtimePlan: { mounts: [] } })
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() === "PUT")
        writes.push(route.request().postDataJSON() as Record<string, unknown>)
      await route.fallback()
    })
    await page.goto("/deploy/7/settings/runtime")
    await expect(runtimeCard.getByText(/^One replica only/)).toHaveCount(0)
    await runtimeCard.getByLabel("Memory limit").fill("256")
    await replicas.getByRole("radio", { name: "3", exact: true }).click()
    await expect(runtimeCard.getByText("3 replicas of each release")).toBeVisible()
    await expect(
      runtimeCard.getByText("3 × 256 MB = 768 MB for the release", { exact: false }),
    ).toBeVisible()
    await page.setViewportSize({ width: 1280, height: 900 })
    await runtimeCard
      .locator("#releases")
      .screenshot({ path: test.info().outputPath("replicas-1280.png") })
    await saveSettings(page)
    await expectSaved(page)
    const saved = writes.at(-1) as { runtime: Record<string, unknown> }
    expect(saved.runtime.replicas).toBe(3)

    // One again is the field left out, as the server writes it back.
    await replicas.getByRole("radio", { name: "1", exact: true }).click()
    await saveSettings(page)
    await expectSaved(page)
    expect("replicas" in (writes.at(-1) as { runtime: Record<string, unknown> }).runtime).toBe(
      false,
    )
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await overflow(page)).toBeLessThanOrEqual(1)
  })

  test("a replicas refusal from the server lands on the replicas field", async ({ page }) => {
    await mockProject(page, { runtimePlan: { mounts: [] } })
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() === "PUT")
        return route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "invalid_plan",
              message:
                "2 replicas need a stateless release: host port 8080 can be held by one container at a time",
              field: "runtime.replicas",
            },
          }),
        })
      await route.fallback()
    })
    await page.goto("/deploy/7/settings/runtime")
    const runtimeCard = page.getByRole("form", { name: "Runtime" })
    await runtimeCard
      .getByRole("radiogroup", { name: "Replicas" })
      .getByRole("radio", { name: "2", exact: true })
      .click()
    await saveSettings(page)
    await expect(
      runtimeCard.getByText(
        "2 replicas need a stateless release: host port 8080 can be held by one container at a time",
      ),
    ).toBeVisible()
    await expect(runtimeCard.getByText("Not saved", { exact: true })).toBeVisible()
  })

  test("adds and saves a health check", async ({ page }) => {
    const writes: Array<Record<string, unknown>> = []
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() === "PUT")
        writes.push(route.request().postDataJSON() as Record<string, unknown>)
      await route.fallback()
    })

    await page.goto("/deploy/7/settings/runtime")
    const checksCard = page.getByRole("form", { name: "Health checks" })
    await expect(checksCard.getByText("No health checks configured.")).toBeVisible()
    // A web project with nothing checking it moves traffic unverified.
    const unverified = checksCard.getByText(/^No readiness check/)
    await expect(unverified).toBeVisible()

    await checksCard.getByRole("button", { name: "Add check" }).click()
    // A new check opens its small form.
    const sheet = page.getByRole("dialog")
    await sheet.getByLabel("Health check 1 name").fill("HTTP readiness")
    await expect(sheet.getByRole("radio", { name: "HTTP" })).toHaveAttribute("aria-checked", "true")
    await expect(sheet.getByText("GET / → 2xx · 20 × 3 s")).toBeVisible()
    // Closing the form saves nothing: the check is one line on the page, in
    // its phase's list, and the page's one Save sends it.
    await sheet.getByRole("button", { name: "Done", exact: true }).click()
    await expect(sheet).toHaveCount(0)
    expect(writes).toHaveLength(0)
    const row = checksCard.getByRole("list", { name: "Readiness checks" }).getByRole("listitem")
    await expect(row).toHaveCount(1)
    await expect(row).toContainText("HTTP readiness")
    await expect(row).toContainText("GET / → 2xx · 20 × 3 s")
    await expect(row).toContainText("gives up ~2m 40s")
    await expect(row).toContainText("Required")
    await expect(unverified).toHaveCount(0)
    await saveSettings(page)
    await expectSaved(page)

    const saved = writes.at(-1) as { checks: Array<Record<string, unknown>> }
    expect(saved.checks).toHaveLength(1)
    expect(saved.checks[0]).toMatchObject({
      name: "HTTP readiness",
      kind: "http",
      phase: "readiness",
      required: true,
    })
    expect(saved.checks[0].config).toMatchObject({
      path: "/",
      attempts: 20,
      timeoutSeconds: 5,
      intervalSeconds: 3,
    })
  })

  test("a read-only role sees no save buttons", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/auth/session", (route) =>
      json(route, {
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read"],
      }),
    )
    await page.goto("/deploy/7/settings/runtime")
    await expect(page.getByRole("heading", { name: "Health checks" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0)
  })
})

test.describe("Runtime settings, drafts and refusals", () => {
  test("a blocked canary keeps replica and privilege warnings without promising a traffic split", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockProject(page, { runtimePlan: { strategy: "canary", privileged: true, replicas: 2 } })
    await page.goto("/deploy/7/settings/runtime")
    const releases = page.locator("#releases")
    await expect(releases.getByText("Will fail on the next deployment")).toBeVisible()
    await expect(releases.getByText("Current strategy, unavailable.")).toBeVisible()
    await expect(releases.getByText(/^Will not save: \/data is writable/)).toBeVisible()
    await expect(releases).not.toContainText(/Canary on|keeps \d+% of the requests|no downtime/)
    await expect(page.getByRole("switch", { name: "Privileged container" })).toBeChecked()
    await expect(page.getByText("Anything that gets into it has the machine")).toBeVisible()
    expect(await overflow(page)).toBeLessThanOrEqual(1)
  })

  test("a switch turned on and off again leaves nothing to save, and a cleared host port keeps its field", async ({
    page,
  }) => {
    const writes: Array<Record<string, unknown>> = []
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() === "PUT")
        writes.push(route.request().postDataJSON() as Record<string, unknown>)
      await route.fallback()
    })
    await page.goto("/deploy/7/settings/runtime")
    const runtimeCard = page.getByRole("form", { name: "Runtime" })

    // Why blue/green fails is said beside the choice, at full ink.
    await expect(
      runtimeCard.getByText(
        "Blue / green and canary are unavailable: /data is writable — two releases cannot share it.",
      ),
    ).toBeVisible()

    // The server leaves `false` out, so off again is what is saved.
    const privileged = runtimeCard.getByRole("switch", { name: "Privileged container" })
    await privileged.click()
    await expect(runtimeCard.getByText("Unsaved changes", { exact: true })).toBeVisible()
    await privileged.click()
    await expect(runtimeCard.getByText("Unsaved changes", { exact: true })).toHaveCount(0)

    // Clearing the port to type another keeps the switch on and the field
    // where it is. With no port the plan is what is saved, so there is
    // nothing to save and the page's bar stays away.
    await runtimeCard.getByRole("switch", { name: /fixed host port/ }).click()
    const hostPort = runtimeCard.getByRole("spinbutton", { name: "Host port" })
    await expect(hostPort).toHaveValue("3000")
    await expect(saveBar(page)).toBeVisible()
    await hostPort.fill("")
    await expect(hostPort).toBeVisible()
    await expect(saveBar(page)).toHaveCount(0)
    expect(writes).toHaveLength(0)
    await hostPort.fill("8080")
    await expect(hostPort).toHaveValue("8080")
    await expect(saveBar(page)).toBeVisible()
    await runtimeCard.getByRole("switch", { name: /fixed host port/ }).click()
    await expect(hostPort).toHaveCount(0)
    await expect(runtimeCard.getByText("Unsaved changes", { exact: true })).toHaveCount(0)
    await expect(saveBar(page)).toHaveCount(0)
  })

  test("a plan refusal that names no field is the form's own sentence, not a toast", async ({
    page,
  }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback()
      await route.fulfill({
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "invalid_plan",
            message: "runtime command passes credential material through argv",
          },
        }),
      })
    })
    await page.goto("/deploy/7/settings/runtime")
    const runtimeCard = page.getByRole("form", { name: "Runtime" })
    await runtimeCard.getByLabel("Memory limit").fill("512")
    await saveSettings(page)

    await expect(runtimeCard.getByRole("alert")).toHaveText(
      "runtime command passes credential material through argv",
    )
    await expect(runtimeCard.getByText("Not saved", { exact: true })).toBeVisible()
    await expect(page.getByText("Could not save runtime settings")).toHaveCount(0)
  })

  test("a command check takes one argument per line as it is typed", async ({ page }) => {
    const writes: Array<Record<string, unknown>> = []
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() === "PUT")
        writes.push(route.request().postDataJSON() as Record<string, unknown>)
      await route.fallback()
    })
    await page.goto("/deploy/7/settings/runtime")
    const checksCard = page.getByRole("form", { name: "Health checks" })
    await checksCard.getByRole("button", { name: "Add check" }).click()
    const sheet = page.getByRole("dialog")
    await sheet.getByRole("radio", { name: "Command" }).click()

    const argv = sheet.getByLabel("Command argv")
    await argv.click()
    await page.keyboard.type("pg_isready")
    await page.keyboard.press("Enter")
    await page.keyboard.type("-U ")
    await page.keyboard.press("Enter")
    await page.keyboard.press("Enter")
    await page.keyboard.type("postgres")
    await expect(argv).toHaveValue("pg_isready\n-U \n\npostgres")
    await expect(sheet.getByText("$ pg_isready -U postgres")).toBeVisible()
    await sheet.getByRole("button", { name: "Done", exact: true }).click()
    // The line on the page says the command as it will run.
    await expect(checksCard.getByText("$ pg_isready -U postgres")).toBeVisible()

    await saveSettings(page)
    await expectSaved(page)
    const saved = writes.at(-1) as { checks: Array<{ config: Record<string, unknown> }> }
    expect(saved.checks[0].config.command).toEqual(["pg_isready", "-U", "postgres"])
    await checksCard.getByRole("button", { name: "Edit Readiness check" }).click()
    await expect(argv).toHaveValue("pg_isready\n-U\npostgres")
    await sheet.getByRole("button", { name: "Done", exact: true }).click()
    await expect(checksCard.getByText("Unsaved changes", { exact: true })).toHaveCount(0)
  })
})

test.describe("Build settings for a Compose stack", () => {
  test("a repository built as Compose keeps its root, platform and cache, and offers no builder", async ({
    page,
  }) => {
    await mockProject(page)
    await page.goto("/deploy/7/settings/build")
    // Saved through the fixture's own endpoint, so the page reads it back as
    // the server would hand it over.
    await page.evaluate(async () => {
      const url = "/api/v1/deploy/7/environments/12/configuration"
      const current = await (await fetch(url)).json()
      await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...current, build: { method: "compose", secrets: [] } }),
      })
    })
    await page.reload()

    const buildCard = page.getByRole("form", { name: "Build" })
    await expect(buildCard.getByText("Compose", { exact: true })).toBeVisible()
    await expect(buildCard.getByRole("group", { name: "Builder" })).toHaveCount(0)
    await expect(buildCard.getByRole("textbox", { name: "Root directory" })).toBeVisible()
    await expect(buildCard.getByRole("textbox", { name: "Target platform" })).toBeVisible()
    await expect(buildCard.getByRole("switch", { name: "Force a clean build" })).toBeVisible()
    await expect(buildCard.getByLabel("Build command")).toHaveCount(0)
  })
})

test.describe("Environment variables", () => {
  async function openPhoneVariables(page: import("@playwright/test").Page, width = 390) {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.setViewportSize({ width, height: 800 })
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/variables/import", (route) =>
      json(route, { desiredRevision: 4, variables: [] }),
    )
    await page.goto("/deploy/7/settings/general")
    await expect(page.getByRole("form", { name: "Source" })).toBeVisible()
    await navigationButton(page).click()
    await page.getByRole("link", { name: /^Variables/ }).click()
  }

  test("Back sets an edit aside in memory and masks the value when reopened on a short phone", async ({
    page,
  }) => {
    await openPhoneVariables(page, 360)
    const edit = variableRow(page, "API_TOKEN").getByRole("button", { name: "Edit API_TOKEN" })
    await edit.click()
    const sheet = page.getByRole("dialog", { name: "Edit variable" })
    const value = sheet.getByLabel("Value", { exact: true })
    await value.fill("phone-draft-only")
    await sheet.getByRole("button", { name: "Show value" }).click()
    await value.focus()
    await page.setViewportSize({ width: 360, height: 375 })
    await expect(value).toBeFocused()
    await expect
      .poll(() =>
        value.evaluate((input) => {
          const box = input.getBoundingClientRect()
          const x = box.left + box.width / 2
          return [box.top + 1, box.bottom - 1].every(
            (y) => document.elementFromPoint(x, y) === input,
          )
        }),
      )
      .toBe(true)
    await page.evaluate(() => history.back())
    await expect(sheet).toHaveCount(0)
    await expect(page).toHaveURL(/\/deploy\/7\/settings\/variables$/)
    await edit.click()
    await expect(value).toHaveValue("phone-draft-only")
    await expect(sheet.getByRole("button", { name: "Show value" })).toBeVisible()
    await sheet.getByRole("button", { name: "Cancel" }).click()
    await edit.click()
    await expect(value).toHaveValue("")
  })

  test("Back keeps a masked secret separate from its reference and saves only the active field", async ({
    page,
  }) => {
    await openPhoneVariables(page)
    const writes: unknown[] = []
    await page.route("**/api/v1/deploy/7/environments/12/variables/API_TOKEN", async (route) => {
      if (route.request().method() === "PUT") writes.push(route.request().postDataJSON())
      await route.fallback()
    })
    const row = variableRow(page, "API_TOKEN")
    const edit = row.getByRole("button", { name: "Edit API_TOKEN" })
    const sheet = page.getByRole("dialog", { name: "Edit variable" })
    const toggle = sheet.getByRole("button", { name: "Reference a stored value" })
    const save = sheet.getByRole("button", { name: "Save variable" })
    const value = sheet.getByLabel("Value", { exact: true })
    const reference = sheet.getByLabel("Typed reference")
    const target = "${{project.AWS_REGION}}"

    await edit.click()
    await sheet.getByRole("button", { name: "Reveal current value" }).click()
    await expect(value).toHaveValue("revealed-browser-secret")
    await toggle.click()
    await expect(reference).toHaveValue("")
    await save.click()
    await expect(sheet.getByRole("alert")).toHaveText("Enter or choose a reference.")
    expect(writes).toHaveLength(0)
    await reference.fill(` ${target} `)
    await sheet.getByRole("radio", { name: "Config" }).click()
    await page.evaluate(() => history.back())
    await expect(sheet).toHaveCount(0)

    await edit.click()
    await expect(reference).toHaveValue(` ${target} `)
    await toggle.click()
    await expect(value).toHaveValue("revealed-browser-secret")
    await expect(value).toHaveCSS("-webkit-text-security", "disc")
    await toggle.click()
    await save.click()
    await expect(sheet).toHaveCount(0)
    await expect(row).toContainText("project.AWS_REGION")
    expect(writes).toEqual([
      { revision: 3, reference: target, sensitivity: "plain", scopes: ["runtime"] },
    ])

    // Reload the saved reference. Its old literal was discarded when Save succeeded.
    await edit.click()
    await expect(reference).toHaveValue(target)
    await toggle.click()
    await expect(value).toHaveValue("")
    await sheet.getByRole("radio", { name: "Secret" }).click()
    await value.fill(" new literal ")
    await save.click()
    await expect(sheet).toHaveCount(0)
    expect(writes.at(-1)).toEqual({
      revision: 4,
      value: " new literal ",
      sensitivity: "secret",
      scopes: ["runtime"],
    })
  })

  test("an import discards a superseded edit and masks the previously revealed row", async ({
    page,
  }) => {
    await openPhoneVariables(page)

    const row = variableRow(page, "API_TOKEN")
    const edit = row.getByRole("button", { name: "Edit API_TOKEN" })
    // On a phone a row's verbs are all in its one menu.
    const actions = row.getByRole("button", { name: "Actions for API_TOKEN" })
    const reveal = page.getByRole("menuitem", { name: "Reveal", exact: true })
    await actions.click()
    await reveal.click()
    await expect(row).toContainText("revealed-browser-secret")
    await edit.click()
    const sheet = page.getByRole("dialog", { name: "Edit variable" })
    const input = sheet.getByLabel("Value", { exact: true })
    await sheet.getByRole("button", { name: "Reveal current value" }).click()
    await expect(input).toHaveValue("revealed-browser-secret")
    await page.evaluate(() => history.back())
    await expect(sheet).toHaveCount(0)

    await page.getByRole("button", { name: "Import .env" }).click()
    await page.getByLabel("Dotenv values").fill("API_TOKEN=replacement")
    await page.getByRole("button", { name: "Import variables" }).click()
    await expect(page.getByText("Variables imported")).toBeVisible()
    await expect(row).not.toContainText("revealed-browser-secret")
    await actions.click()
    await expect(reveal).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)
    await edit.click()
    await expect(input).toHaveValue("")
  })

  test("an import clears a parked Add draft only when it writes the same name", async ({
    page,
  }) => {
    await openPhoneVariables(page)
    const add = page.getByRole("button", { name: "Add variable" })
    const sheet = page.getByRole("dialog", { name: "Add variable" })
    const name = sheet.getByLabel("Variable name")
    const value = sheet.getByLabel("Value", { exact: true })
    await add.click()
    await name.fill(" NEXT_TOKEN ")
    await value.fill("parked-draft")

    for (const imported of ["OTHER_TOKEN", "NEXT_TOKEN"]) {
      await page.evaluate(() => history.back())
      await expect(sheet).toHaveCount(0)
      await page.getByRole("button", { name: "Import .env" }).click()
      await page.getByLabel("Dotenv values").fill(`${imported}=replacement`)
      await page.getByRole("button", { name: "Import variables" }).click()
      await expect(page.getByRole("dialog", { name: "Import a .env" })).toHaveCount(0)
      await add.click()
      await expect(name).toHaveValue(imported === "NEXT_TOKEN" ? "" : " NEXT_TOKEN ")
      await expect(value).toHaveValue(imported === "NEXT_TOKEN" ? "" : "parked-draft")
    }
  })

  test("adds a variable and shows it pending beside the existing secret", async ({ page }) => {
    await mockProject(page)
    await page.addInitScript(() => {
      sessionStorage.setItem(
        "jd.session.state.entry.deploy.7.12.variables.name",
        JSON.stringify("OLD_VARIABLE_DRAFT"),
      )
    })
    await page.goto("/deploy/7/settings/variables")

    await expect(page.getByRole("heading", { name: "Environment variables" })).toBeVisible()
    await expect(variableRow(page, "API_TOKEN")).toBeVisible()
    await expect(variableRow(page, "API_TOKEN").getByText("Pending")).toBeVisible()
    // Who can read it is said by name, whatever the three slots look like.
    await expect(variableRow(page, "API_TOKEN").getByText("Reaches runtime")).toBeAttached()
    // Every count is a chip over the list, and the chip narrows the list to it.
    await expect(page.getByRole("button", { name: /^Pending/ })).toBeVisible()

    // The list comes first; adding one is a sheet from the section's head, and
    // while it is open the sheet's own command is the only "Add variable".
    await page.getByRole("button", { name: "Add variable" }).click()
    const editor = page.getByRole("dialog", { name: "Add variable" })
    await editor.getByLabel("Variable name").fill("database_url")
    await editor.getByLabel("Value", { exact: true }).fill("postgres://example")
    expect(
      await page.evaluate(() =>
        /OLD_VARIABLE_DRAFT|DATABASE_URL|postgres:\/\/example/.test(
          JSON.stringify([location.href, history.state, localStorage, sessionStorage]),
        ),
      ),
    ).toBe(false)
    await page.getByRole("button", { name: "Add variable" }).click()
    await expect(page.getByText("Variable saved")).toBeVisible()
    await expect(editor).toHaveCount(0)
    await expect(variableRow(page, "DATABASE_URL")).toBeVisible()

    await page.setViewportSize({ width: 1280, height: 900 })
    await page.screenshot({ path: test.info().outputPath("variables-1280.png"), fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await overflow(page)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: test.info().outputPath("variables-390.png"), fullPage: true })
  })

  test("reveals and hides a variable's stored value", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/settings/variables")

    const row = variableRow(page, "API_TOKEN")
    await row.getByRole("button", { name: "Reveal" }).click()
    await expect(row.getByText("revealed-browser-secret")).toBeVisible()
    await row.getByRole("button", { name: "Hide" }).click()
    await expect(row.getByText("revealed-browser-secret")).toHaveCount(0)
  })

  for (const { width, height } of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
  ]) {
    test(`revealing a long value moves nothing at ${width}px`, async ({ page, context }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"])
      // The list lands in a stagger; the measure is of the settled page.
      await page.emulateMedia({ reducedMotion: "reduce" })
      await page.setViewportSize({ width, height })
      const long = `-----BEGIN KEY-----\n${"a1b2c3d4".repeat(40)}\n-----END KEY-----`
      await mockProject(page, { showcase: true })
      await page.route("**/variables/*/reveal", (route) =>
        json(route, { name: "API_TOKEN", value: long }),
      )
      await page.goto("/deploy/7/settings/variables")

      const row = variableRow(page, "API_TOKEN")
      const next = page.getByRole("list", { name: "Environment variables" }).locator("li").last()
      await expect(row).toBeVisible()
      await risen(page)
      const box = await row.boundingBox()
      const nextBox = await next.boundingBox()
      // One line wide and two on a phone, with nothing hanging under the mark.
      expect(box?.height).toBeLessThanOrEqual(width === 390 ? 60 : 48)

      // A phone's row keeps its verbs in its one menu.
      const press = async (verb: string) => {
        if (width !== 390) return row.getByRole("button", { name: verb }).click()
        await row.getByRole("button", { name: "Actions for API_TOKEN" }).click()
        await page.getByRole("menuitem", { name: verb }).click()
        await expect(page.getByRole("menu")).toHaveCount(0)
      }
      await press("Reveal")
      const value = row.getByLabel("Value of API_TOKEN")
      await expect(value).toBeVisible()
      // A row's height alone would pass with the value clipped out of sight, so
      // the value's own line and the row after it are measured as well.
      await risen(page)
      expect((await value.boundingBox())?.height).toBeLessThanOrEqual(20)
      expect(await row.boundingBox()).toEqual(box)
      expect(await next.boundingBox()).toEqual(nextBox)
      expect(await overflow(page)).toBeLessThanOrEqual(1)

      await press("Copy API_TOKEN")
      // One line on screen, and every line of it on the clipboard.
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(long)
    })
  }

  test("nothing stands under the section's title but the list", async ({ page }) => {
    await mockProject(page, { showcase: true })
    await page.goto("/deploy/7/settings/variables")
    const section = page.locator("section", {
      has: page.getByRole("heading", { name: "Environment variables" }),
    })
    const title = await section
      .getByRole("heading", { name: "Environment variables" })
      .boundingBox()
    const add = await section.getByRole("button", { name: "Add variable" }).boundingBox()
    const search = await section.getByLabel("Search variables").boundingBox()
    // The head is one line, and the search begins right under it.
    expect(
      Math.abs(
        (title?.y ?? 0) + (title?.height ?? 0) / 2 - ((add?.y ?? 0) + (add?.height ?? 0) / 2),
      ),
    ).toBeLessThanOrEqual(6)
    expect((search?.y ?? 0) - ((add?.y ?? 0) + (add?.height ?? 0))).toBeLessThanOrEqual(24)
  })

  test("rotating or generating a secret shows the value once", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/settings/variables")

    const row = variableRow(page, "API_TOKEN")
    await row.getByRole("button", { name: "Actions for API_TOKEN" }).click()
    await page.getByRole("menuitem", { name: "Rotate" }).click()
    await expect(page.getByText("API_TOKEN was generated")).toBeVisible()
    await expect(page.getByText("rotated-browser-secret")).toBeVisible()
    await page.getByRole("button", { name: "Dismiss" }).click()
    await expect(page.getByText("rotated-browser-secret")).toHaveCount(0)

    await page.getByRole("button", { name: "Add variable" }).click()
    await page.getByLabel("Variable name").fill("new_secret")
    await page.getByRole("button", { name: "Generate secret" }).click()
    await expect(page.getByText("NEW_SECRET was generated")).toBeVisible()
    await expect(page.getByText("generated-browser-secret")).toBeVisible()
  })

  test("removing a variable asks for confirmation before deleting it", async ({ page }) => {
    const deletes: unknown[] = []
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/variables/API_TOKEN", async (route) => {
      if (route.request().method() !== "DELETE") return route.fallback()
      deletes.push(route.request().postDataJSON())
      await json(route, { desiredRevision: 4 })
    })

    await page.goto("/deploy/7/settings/variables")
    const row = variableRow(page, "API_TOKEN")
    await row.getByRole("button", { name: "Actions for API_TOKEN" }).click()
    await page.getByRole("menuitem", { name: "Remove" }).click()
    await expect(page.getByRole("heading", { name: "Remove API_TOKEN" })).toBeVisible()
    await page.getByRole("button", { name: "Remove variable" }).click()

    await expect(page.getByText("Remove API_TOKEN completed")).toBeVisible()
    expect(deletes.at(-1)).toEqual({ revision: 3 })
  })

  test("imports a dotenv paste with the chosen scopes and sensitivity", async ({ page }) => {
    const imports: unknown[] = []
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/variables/import", async (route) => {
      imports.push(route.request().postDataJSON())
      await json(route, { desiredRevision: 4, variable: {}, variables: [] })
    })

    await page.goto("/deploy/7/settings/variables")
    await page.getByRole("button", { name: "Import .env" }).click()
    await expect(
      page.getByRole("dialog", { name: "Import a .env" }).locator(':scope > [tabindex="-1"]'),
    ).toBeFocused()
    await page.getByLabel("Dotenv values").fill("FOO=bar\nBAZ=qux")
    expect(
      await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes("FOO=bar")),
    ).toBe(false)
    // Every name in the paste is listed with what importing it does before
    // anything is written.
    const preview = page.getByRole("list", { name: "What this imports" })
    await expect(preview.getByRole("listitem")).toHaveCount(2)
    await expect(preview.getByRole("listitem").first()).toContainText("FOO")
    await expect(preview.getByText("new", { exact: true })).toHaveCount(2)
    await page.getByRole("button", { name: "Import variables" }).click()
    await expect(page.getByText("Variables imported")).toBeVisible()

    expect(imports.at(-1)).toMatchObject({
      revision: 3,
      dotenv: "FOO=bar\nBAZ=qux",
      sensitivity: "secret",
      scopes: ["runtime"],
    })
  })

  test("a paste the server's dry run refuses as a whole says why, and cannot be imported", async ({
    page,
  }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/variables/import**", (route) =>
      route.fulfill({
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "variable_cycle", message: "A references B, which references A" },
        }),
      }),
    )

    await page.goto("/deploy/7/settings/variables")
    await page.getByRole("button", { name: "Import .env" }).click()
    await page.getByLabel("Dotenv values").fill("A=${{variable.B}}\nB=${{variable.A}}")
    await expect(page.getByText("A references B, which references A")).toBeVisible()
    await expect(page.getByRole("button", { name: "Import variables" })).toBeDisabled()
  })

  test("a read-only role sees no add, generate or save controls", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/auth/session", (route) =>
      json(route, {
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read"],
      }),
    )
    await page.goto("/deploy/7/settings/variables")
    await expect(variableRow(page, "API_TOKEN")).toBeVisible()
    await expect(page.getByRole("button", { name: "Add variable" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Generate secret" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Import .env" })).toHaveCount(0)
    // A row a reader cannot edit is still drawn, but offers no editor.
    await expect(page.getByRole("button", { name: "Edit API_TOKEN" })).toHaveCount(0)
  })

  test("editing a variable requires a real value again, and saves it non-empty", async ({
    page,
  }) => {
    const writes: unknown[] = []
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/variables/API_TOKEN", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback()
      writes.push(route.request().postDataJSON())
      await route.fallback()
    })

    await page.goto("/deploy/7/settings/variables")
    const row = variableRow(page, "API_TOKEN")
    await row.getByRole("button", { name: "Actions for API_TOKEN" }).click()
    await page.getByRole("menuitem", { name: "Edit" }).click()

    // Scoped to the add/edit form (the page's only <form>): the dev
    // server's own Next.js dev-tools overlay carries an unrelated `alert`
    // role on every page.
    const form = page.locator("form")
    await expect(page.getByRole("button", { name: "Save variable" })).toBeVisible()
    await expect(page.getByLabel("Value", { exact: true })).toHaveValue("")
    await expect(form.getByRole("alert")).toHaveCount(0)

    // A scope is changed, but the value is left blank — loadIntoForm never
    // reads the stored secret back, so this must be refused, not sent empty.
    await page.getByRole("switch", { name: /^Build/ }).click()
    await page.getByRole("button", { name: "Save variable" }).click()
    await expect(form.getByRole("alert")).toHaveText(
      "Enter the value again — the dashboard does not read it back.",
    )
    expect(writes).toHaveLength(0)

    await page.getByLabel("Value", { exact: true }).fill("sk_live_regenerated")
    await page.getByRole("button", { name: "Save variable" }).click()
    await expect(page.getByText("Variable saved")).toBeVisible()
    expect(writes.at(-1)).toMatchObject({
      revision: 3,
      value: "sk_live_regenerated",
      scopes: ["runtime", "build"],
    })
  })

  test("rotating a secret disables the row's other actions while pending, and retries a stale revision once", async ({
    page,
  }) => {
    await mockProject(page)
    let releaseRotate: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      releaseRotate = resolve
    })
    let attempts = 0
    await page.route(
      "**/api/v1/deploy/7/environments/12/variables/API_TOKEN/rotate",
      async (route) => {
        attempts += 1
        if (attempts === 1) {
          await gate
          await route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "revision_conflict", message: "stale" } }),
          })
          return
        }
        await route.fallback()
      },
    )

    await page.goto("/deploy/7/settings/variables")
    const row = variableRow(page, "API_TOKEN")
    await row.getByRole("button", { name: "Actions for API_TOKEN" }).click()
    await page.getByRole("menuitem", { name: "Rotate" }).click()

    await expect(row.getByRole("button", { name: "Reveal" })).toBeDisabled()
    await expect(page.getByRole("button", { name: "Add variable" })).toBeDisabled()
    await expect(page.getByRole("button", { name: "Import .env" })).toBeDisabled()
    releaseRotate()

    await expect(page.getByText("API_TOKEN was generated")).toBeVisible()
    expect(attempts).toBe(2)
    await expect(row.getByRole("button", { name: "Reveal" })).toBeEnabled()
  })

  test("an unrecoverable row action error shows as a toast, never inside the editor", async ({
    page,
  }) => {
    await mockProject(page)
    await page.route(
      "**/api/v1/deploy/7/environments/12/variables/API_TOKEN/rotate",
      async (route) => {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "internal", message: "rotation service is down" },
          }),
        })
      },
    )
    await page.goto("/deploy/7/settings/variables")
    const row = variableRow(page, "API_TOKEN")
    await row.getByRole("button", { name: "Actions for API_TOKEN" }).click()
    await page.getByRole("menuitem", { name: "Rotate" }).click()

    await expect(page.getByText("Could not rotate API_TOKEN")).toBeVisible()
    // The editor never opened for it, and the row carries no inline refusal.
    await expect(page.locator("form")).toHaveCount(0)
    await expect(
      page
        .getByRole("list", { name: "Environment variables" })
        .getByText("rotation service is down"),
    ).toHaveCount(0)
  })
})

test.describe("Danger zone", () => {
  test("a stop refusal shows the server's message as a toast and re-reads the state", async ({
    page,
  }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/runs", async (route) => {
      if (route.request().method() !== "POST") return route.fallback()
      const body = route.request().postDataJSON() as { operation: string }
      if (body.operation !== "stop") return route.fallback()
      await route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "already_stopped", message: "The application is already stopped." },
        }),
      })
    })
    let reads = 0
    await page.route("**/api/v1/deploy/7?log=false", async (route) => {
      if (route.request().method() === "GET") reads += 1
      await route.fallback()
    })

    await page.goto("/deploy/7/settings/danger")
    await expect(page.getByRole("heading", { name: "Stop the application" })).toBeVisible()
    const readsBeforeClick = reads
    // The header menu's own verb, so it asks first, as the menu does.
    await page.getByRole("button", { name: "Stop", exact: true }).click()
    await page.getByRole("dialog").getByRole("button", { name: "Stop", exact: true }).click()

    await expect(page.getByText("Could not stop the application")).toBeVisible()
    await expect(page.getByText("The application is already stopped.")).toBeVisible()
    // Re-reads immediately rather than leaving the card's own "stopped"
    // disagreeing with the server for up to the next 5s poll.
    await expect.poll(() => reads).toBeGreaterThan(readsBeforeClick)
  })

  test("without the destructive capability there is no Stop or Restart, only Rebuild", async ({
    page,
  }) => {
    await mockProject(page)
    await page.route("**/api/v1/auth/session", (route) =>
      json(route, {
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read", "service.control", "system.admin"],
      }),
    )
    await page.goto("/deploy/7/settings/danger")
    await expect(page.getByRole("button", { name: "Deployment actions" })).toBeVisible()
    await expect(page.getByRole("heading", { name: "Stop the application" })).toHaveCount(0)
    // Acts the role cannot take are not drawn, and the empty page says why.
    await expect(
      page.getByText("Your role cannot stop, archive or delete this deployment."),
    ).toBeVisible()

    // The header's menu takes the service down through the same operations,
    // so it agrees with the card: stopping and restarting need `destructive`,
    // a rebuild does not.
    await page.getByRole("button", { name: "Deployment actions" }).click()
    await expect(page.getByRole("menuitem", { name: "Rebuild without cache" })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: "Stop", exact: true })).toHaveCount(0)
    await expect(page.getByRole("menuitem", { name: "Restart" })).toHaveCount(0)
  })
})

test.describe("Build settings for static output and Python", () => {
  test("static output offers the single-page fallback and Python shows its version", async ({
    page,
  }) => {
    const writes: Array<Record<string, unknown>> = []
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() === "PUT")
        writes.push(route.request().postDataJSON() as Record<string, unknown>)
      await route.fallback()
    })

    await page.goto("/deploy/7/settings/build")
    const buildCard = page.getByRole("form", { name: "Build" })
    const builder = buildCard.getByRole("group", { name: "Builder" })

    // A server has nothing for nginx to fall back to, so the switch only
    // appears once there is static output.
    await expect(buildCard.getByRole("switch", { name: "Single-page application" })).toHaveCount(0)
    await buildCard.getByLabel("Output directory").fill("dist")
    const fallback = buildCard.getByRole("switch", { name: "Single-page application" })
    await expect(fallback).toBeVisible()
    await fallback.click()
    await saveSettings(page)
    await expectSaved(page)
    let saved = writes.at(-1) as { build: Record<string, unknown> }
    expect(saved.build.spaFallback).toBe(true)
    expect(saved.build.outputDirectory).toBe("dist")

    await builder.getByRole("button", { name: /^Python/ }).click()
    await expect(buildCard.getByLabel("Package manager")).toHaveCount(0)
    await buildCard.getByRole("radio", { name: "3.12" }).click()
    await saveSettings(page)
    await expectSaved(page)
    saved = writes.at(-1) as { build: Record<string, unknown> }
    expect(saved.build.recipe).toBe("python")
    expect(saved.build.pythonVersion).toBe("3.12")
    expect(saved.build.packageManager).toBeUndefined()

    // Leaving the recipes for a Dockerfile takes the recipe with it: the
    // server refuses a recipe on any other builder.
    await builder.getByRole("button", { name: /^Dockerfile/ }).click()
    await buildCard.getByLabel("Dockerfile path").fill("deploy/Dockerfile")
    await saveSettings(page)
    await expect.poll(() => writes.length).toBe(3)
    saved = writes.at(-1) as { build: Record<string, unknown> }
    expect(saved.build.method).toBe("dockerfile")
    expect(saved.build.dockerfile).toBe("deploy/Dockerfile")
    expect(saved.build.recipe).toBeUndefined()
    expect(saved.build.pythonVersion).toBeUndefined()
  })

  test("Railpack is offered beside the recipes with its provider and configuration file", async ({
    page,
  }) => {
    const writes: Array<Record<string, unknown>> = []
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() === "PUT")
        writes.push(route.request().postDataJSON() as Record<string, unknown>)
      await route.fallback()
    })

    await page.goto("/deploy/7/settings/build")
    const buildCard = page.getByRole("form", { name: "Build" })
    const builder = buildCard.getByRole("group", { name: "Builder" })
    await builder.getByRole("button", { name: /^Railpack/ }).click()
    await expect(builder.getByRole("button", { name: /^Railpack/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    // What decides the build, and what it pins and what it does not.
    await expect(buildCard.getByText(/the builder Railway and Coolify use/)).toBeVisible()
    await expect(
      buildCard.getByText(/pinned by digest; the builder and runtime images/),
    ).toBeVisible()
    // The recipe's own fields leave with it; Railpack serves static output itself.
    await expect(buildCard.getByRole("group", { name: "Package manager" })).toHaveCount(0)
    await expect(buildCard.getByLabel("Output directory")).toHaveCount(0)

    await buildCard.getByLabel("Provider").click()
    await page.getByRole("option", { name: "Python" }).click()
    await buildCard.getByLabel("Configuration file").fill("../railpack.json")
    await saveSettings(page)
    await expect(buildCard.getByText(/Name a \.json file inside the root directory/)).toBeVisible()
    expect(writes).toHaveLength(0)

    await buildCard.getByLabel("Configuration file").fill("deploy/railpack.json")
    await saveSettings(page)
    await expectSaved(page)
    const saved = writes.at(-1) as { build: Record<string, unknown> }
    expect(saved.build.method).toBe("railpack")
    expect(saved.build.railpackProvider).toBe("python")
    expect(saved.build.railpackConfig).toBe("deploy/railpack.json")
    expect(saved.build.recipe).toBeUndefined()
    expect(saved.build.packageManager).toBeUndefined()
    expect(saved.build.outputDirectory).toBeUndefined()

    await page.setViewportSize({ width: 1280, height: 900 })
    await page.screenshot({
      path: test.info().outputPath("build-railpack-1280.png"),
      fullPage: true,
    })
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await overflow(page)).toBeLessThanOrEqual(1)
    await page.screenshot({
      path: test.info().outputPath("build-railpack-390.png"),
      fullPage: true,
    })
  })
})

test.describe("Settings lists are one line each, and a line opens its small form", () => {
  for (const width of [1280, 390]) {
    test(`health checks at ${width}: one height, columns in line, the form edits the page's draft`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      const writes: Array<{ checks: Array<Record<string, unknown>> }> = []
      await mockProject(page, { normalized: true, showcase: true })
      await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
        if (route.request().method() === "PUT") writes.push(route.request().postDataJSON())
        await route.fallback()
      })
      await page.goto("/deploy/7/settings/runtime")
      // No row of figures opens a settings page.
      await expect(page.locator('[data-slot="stat-grid"]')).toHaveCount(0)

      const form = page.getByRole("form", { name: "Health checks" })
      const readiness = form.getByRole("list", { name: "Readiness checks" }).getByRole("listitem")
      const smoke = form.getByRole("list", { name: "Smoke checks" }).getByRole("listitem")
      await expect(readiness).toHaveCount(1)
      await expect(smoke).toHaveCount(1)
      await expect(readiness).toContainText("GET /health → 2xx · 20 × 3 s")
      await expect(readiness).toContainText("Required")
      await expect(smoke).toContainText("Optional")
      // No check's fields are on the page until its line is opened.
      await expect(form.getByLabel("Health check 1 name")).toHaveCount(0)

      await risen(page)
      const first = (await readiness.boundingBox())!
      const second = (await smoke.boundingBox())!
      expect(first.height).toBe(second.height)
      expect(first.x + first.width).toBeLessThanOrEqual(width)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )

      // The line opens the check's form, which edits the draft: the line
      // changes its word, keeps its height, and the row under it stays put.
      await form.getByRole("button", { name: "Edit Answers on /health" }).click()
      const sheet = page.getByRole("dialog")
      await expect(sheet.getByText("Save this draft on the Runtime page")).toBeVisible()
      await expect(sheet.getByLabel("Health check 1 name")).toHaveValue("Answers on /health")
      await sheet.getByRole("switch", { name: "Required" }).click()
      await sheet.getByRole("button", { name: "Done", exact: true }).click()
      await expect(sheet).toHaveCount(0)
      await expect(readiness).toContainText("Optional")
      await risen(page)
      const after = (await readiness.boundingBox())!
      expect(after.height).toBe(first.height)
      // Measured from the row above: the page may have scrolled under the form.
      expect((await smoke.boundingBox())!.y - after.y).toBe(second.y - first.y)
      expect(writes).toHaveLength(0)
      await expect(saveBar(page)).toContainText("Health checks")

      // Removing is on the line where there is room for it, and in the
      // form's foot at every width.
      if (width === 390) {
        await form.getByRole("button", { name: "Edit Checkout page renders" }).click()
        await sheet.getByRole("button", { name: "Remove", exact: true }).click()
      } else {
        await form
          .getByRole("button", { name: "Remove health check Checkout page renders" })
          .click()
      }
      await expect(smoke).toHaveCount(0)
      await saveSettings(page)
      await expectSaved(page)
      expect(writes.at(-1)!.checks).toEqual([
        expect.objectContaining({ name: "Answers on /health", required: false }),
      ])
    })

    test(`release tasks at ${width}: one height with and without a last run, and the order is changed on the line`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      const writes: Array<{ build: { releaseTasks: Array<Record<string, unknown>> } }> = []
      await mockProject(page, { normalized: true, showcase: true })
      await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
        if (route.request().method() === "PUT") writes.push(route.request().postDataJSON())
        await route.fallback()
      })
      await page.goto("/deploy/7/settings/build")
      await expect(page.locator('[data-slot="stat-grid"]')).toHaveCount(0)

      const form = page.getByRole("form", { name: "Release tasks" })
      await expect(form.getByText(/A failing task stops the release/)).toBeVisible()
      const rows = form
        .getByRole("list", { name: "Release tasks, in the order they run" })
        .getByRole("listitem")
      await expect(rows).toHaveCount(1)
      await expect(rows.first()).toContainText("Migrate the database")
      await expect(rows.first()).toContainText("bun run db:migrate")
      await expect(rows.first()).toContainText("5 min")
      await expect(form.getByLabel("Release task 1 command")).toHaveCount(0)

      // A second task, from a starter: its form opens on the command.
      await form.getByRole("button", { name: "Add release task", exact: true }).click()
      const sheet = page.getByRole("dialog")
      await expect(sheet.getByText("Save this draft on the Build page")).toBeVisible()
      await sheet.getByLabel("Release task 2 name").fill("Warm the cache")
      await sheet.getByLabel("Release task 2 command").fill("bun run warm")
      await sheet.getByRole("button", { name: "Done", exact: true }).click()
      await expect(rows).toHaveCount(2)

      await risen(page)
      const first = (await rows.nth(0).boundingBox())!
      const second = (await rows.nth(1).boundingBox())!
      expect(first.height).toBe(second.height)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )

      // The order they run in is changed on the line, by the row's menu where
      // two arrows have no room beside the name.
      if (width === 390) {
        await rows.nth(1).getByRole("button", { name: "Order of 2 Warm the cache" }).click()
        await page.getByRole("menuitem", { name: "Move up" }).click()
        await expect(page.getByRole("menu")).toHaveCount(0)
      } else {
        await rows.nth(1).getByRole("button", { name: "Move up" }).click()
      }
      await expect(rows.nth(0)).toContainText("Warm the cache")
      await expect(rows.nth(1)).toContainText("Migrate the database")
      await risen(page)
      const moved = (await rows.nth(0).boundingBox())!
      expect(moved.height).toBe(first.height)
      expect((await rows.nth(1).boundingBox())!.y - moved.y).toBe(second.y - first.y)

      // Removing is in the form's foot.
      await form.getByRole("button", { name: "Edit release task 2 Migrate the database" }).click()
      await sheet.getByRole("button", { name: "Remove", exact: true }).click()
      await expect(sheet).toHaveCount(0)
      await expect(rows).toHaveCount(1)
      await saveSettings(page)
      await expectSaved(page)
      expect(writes.at(-1)!.build.releaseTasks).toEqual([
        expect.objectContaining({ name: "Warm the cache", command: "bun run warm" }),
      ])
    })
  }

  test("a read-only account opens a check and a task to read them, with nothing to change them by", async ({
    page,
  }) => {
    await mockProject(page, { normalized: true, showcase: true })
    await page.route("**/api/v1/auth/session", (route) =>
      json(route, {
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read"],
      }),
    )
    await page.goto("/deploy/7/settings/runtime")
    const checks = page.getByRole("form", { name: "Health checks" })
    await expect(checks.getByRole("button", { name: "Add check" })).toHaveCount(0)
    await expect(checks.getByRole("button", { name: /^Remove health check/ })).toHaveCount(0)
    await checks.getByRole("button", { name: "Open Answers on /health" }).click()
    const sheet = page.getByRole("dialog")
    await expect(sheet.getByLabel("Health check 1 name")).toHaveAttribute("readonly", "")
    await expect(sheet.getByRole("switch", { name: "Required" })).toBeDisabled()
    await expect(sheet.getByRole("button", { name: "Remove", exact: true })).toHaveCount(0)
    await sheet.getByRole("button", { name: "Done", exact: true }).click()
    await expect(saveBar(page)).toHaveCount(0)

    await page.goto("/deploy/7/settings/build")
    const tasks = page.getByRole("form", { name: "Release tasks" })
    await expect(tasks.getByRole("button", { name: "Add release task" })).toHaveCount(0)
    await expect(tasks.getByRole("button", { name: "Move up" })).toHaveCount(0)
    await tasks.getByRole("button", { name: "Open release task 1 Migrate the database" }).click()
    await expect(sheet.getByLabel("Release task 1 command")).toHaveAttribute("readonly", "")
    await expect(sheet.getByRole("button", { name: "Remove", exact: true })).toHaveCount(0)
  })

  test("a switch says one clause, and the reasoning is behind the mark on its section's facts line", async ({
    page,
  }) => {
    await mockProject(page, { normalized: true, showcase: true, runtimePlan: { mounts: [] } })
    await page.goto("/deploy/7/settings/runtime")
    const replay = page.locator("#replay")
    await expect(replay).toContainText("Stops a release that answers them differently, or slower")
    await expect(replay.getByText(/without cookies, credentials or bodies/)).toHaveCount(0)
    await replay.getByRole("button", { name: "How traffic replay works" }).hover()
    await expect(page.getByRole("tooltip")).toContainText("without cookies, credentials or bodies")
    await page.mouse.move(0, 0)

    const sleep = page.locator("#sleep")
    await expect(sleep).toContainText("The next request wakes it, and waits for it")
    await expect(sleep.getByRole("button", { name: "How sleeping works" })).toBeVisible()

    // What the strategy does with the two releases is one sentence under the
    // choice, not a picture.
    await expect(
      page.getByRole("list", {
        name: "Which release the route sends requests to during a deployment",
      }),
    ).toHaveCount(0)
    await expect(
      page.getByText(
        "Release #2 answers until the new one is ready; the new one takes every request once its checks pass.",
      ),
    ).toBeVisible()
    await page.getByRole("button", { name: "Release stop first" }).click()
    await expect(
      page.getByText("Release #2 stops first; the new one starts after it: a moment of downtime."),
    ).toBeVisible()
  })
})

test.describe("Danger, Storage, Databases and Domains read at a glance", () => {
  for (const width of [1280, 390]) {
    test(`the danger zone's lifecycle reads in full at ${width}, and an act's reach is marks`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await mockProject(page, { normalized: true, showcase: true })
      await page.goto("/deploy/7/settings/danger")
      const strip = page.getByRole("list", { name: "Now: In use" })
      for (const step of ["In use", "Archived", "Deleted"]) {
        const word = strip.getByText(step, { exact: true })
        await expect(word).toBeVisible()
        // The whole word, not its first letters.
        expect(
          await word.evaluate((el) => el.scrollWidth <= el.clientWidth),
          `${step} is cut off`,
        ).toBe(true)
      }
      await expect(strip.getByRole("listitem").first()).toHaveAttribute("aria-current", "step")

      const stops = page.getByRole("list", { name: "Stops" })
      await expect(stops.getByRole("listitem")).toHaveText([
        "git watching on main",
        "2 webhooks",
        "1 schedule",
        "1 preview environment",
      ])
      // Each thing is drawn as what it is beside its count.
      await expect(stops.locator("svg, img")).toHaveCount(4)
      await expect(page.getByRole("list", { name: "Keeps" }).getByRole("listitem")).toHaveText([
        "its runtime",
        "3 domains",
        "1 volume",
        "2 releases",
      ])
      const held = page.getByRole("group", { name: "Archive the deployment first" })
      await expect(held.getByRole("heading")).toHaveText([
        "Remove managed resources",
        "Delete permanently",
      ])
      await expect(held).toContainText("Linked and observed resources stay")
      await expect(held).toContainText("Routes are removed by default")
      await expect(held).toContainText("Containers, images, files and data stay")
      await expect(held.getByRole("button")).toHaveCount(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    })
  }

  test("Storage says what the mounts are under its title, and names its columns once", async ({
    page,
  }) => {
    await mockProject(page, { normalized: true, showcase: true })
    await page.goto("/deploy/7/settings/storage")
    const section = page.locator('[data-slot="setting"]').first()
    await expect(section).toContainText(/2 mounts · [\d.]+ MB · 1 missing/)
    const rows = section.getByRole("list", { name: "Mounts" }).getByRole("listitem")
    await expect(rows).toHaveCount(2)
    // Every field keeps its name for a screen reader; only the first row draws it.
    await expect(rows.nth(1).getByLabel("Source")).toBeVisible()
    const drawn = async (row: number) =>
      rows
        .nth(row)
        .locator("label", { hasText: "Source" })
        .evaluate((el) => el.getBoundingClientRect().height > 4)
    expect(await drawn(0)).toBe(true)
    expect(await drawn(1)).toBe(false)

    await expect(rows.nth(0).getByText("Writable", { exact: true })).toBeVisible()
    await expect(
      rows.nth(1).getByText("Read only", { exact: true }).filter({ visible: true }),
    ).toBeVisible()
    await expect(rows.nth(0).getByRole("button", { name: "Read only" })).toHaveAttribute(
      "aria-pressed",
      "false",
    )
    // Stacked on a phone, each row carries its own names again.
    await page.setViewportSize({ width: 390, height: 900 })
    expect(await drawn(1)).toBe(true)
    const writable = rows.nth(0)
    const readOnly = rows.nth(1)
    await expect(writable.getByText("Writable", { exact: true })).toBeVisible()
    await expect(
      readOnly.getByText("Read only", { exact: true }).filter({ visible: true }),
    ).toBeVisible()
    await expect(writable.getByText("never removed", { exact: true })).toBeVisible()
    await expect(readOnly.getByText("removed with the project", { exact: true })).toBeVisible()
    const lock = writable.getByRole("button", { name: "Read only", exact: true })
    await expect(lock).toHaveAttribute("aria-pressed", "false")
    await lock.click()
    await expect(lock).toHaveAttribute("aria-pressed", "true")
    await expect(
      writable.getByText("Read only", { exact: true }).filter({ visible: true }),
    ).toBeVisible()
    await expect(writable.getByText("Writable", { exact: true })).toHaveCount(0)
    expect(await overflow(page)).toBeLessThanOrEqual(1)
  })

  test("Edge rules with none is a row that adds the first, and a reader without the role gets a sentence", async ({
    page,
  }) => {
    await mockProject(page, { normalized: true })
    await page.goto("/deploy/7/settings/domains")
    const form = page.getByRole("form", { name: "Edge rules" })
    const empty = form.getByRole("list", { name: "Edge rules" }).getByRole("listitem")
    await expect(empty).toHaveCount(1)
    await expect(empty).toContainText("No rules: every request reaches the application")
    await form.getByRole("button", { name: "Add a rule" }).click()
    await expect(form.getByRole("listitem", { name: /^Rule 1:/ })).toBeVisible()
    await expect(saveBar(page)).toContainText("Edge rules")
    await saveBar(page).getByRole("button", { name: "Discard", exact: true }).click()
    await expect(empty).toHaveCount(1)

    await page.route("**/api/v1/auth/session", (route) =>
      json(route, {
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read"],
      }),
    )
    await page.reload()
    await expect(form.getByText("No rules: every request reaches the application.")).toBeVisible()
    await expect(form.getByRole("button", { name: "Add a rule" })).toHaveCount(0)
  })

  test("Databases says what the last gate did on the backup section's head, with no empty section under the page", async ({
    page,
  }) => {
    await mockProject(page, { normalized: true })
    await page.goto("/deploy/7/settings/databases")
    await expect(page.getByRole("heading", { name: "Backup before a release" })).toBeVisible()
    await expect(page.getByRole("heading", { name: "Latest backup gate evidence" })).toHaveCount(0)
    const head = page.locator('[data-slot="setting"]', {
      has: page.getByRole("heading", { name: "Backup before a release" }),
    })
    await expect(head).toContainText(
      /Last gate: deployment #\d+ ran no backup policy|No deployment has run the gate yet/,
    )
  })
})
