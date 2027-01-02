import { expect, test, type Page } from "@playwright/test"
import {
  deployment,
  healthyOperations,
  json,
  mockProject,
  now,
  project,
  run as fixtureRun,
  steps as fixtureSteps,
} from "./deploy-fixture"
import type { DeploymentEngineRun, DeploymentStep } from "../../src/lib/types"

/**
 * The deployment (run) page: its own destination outside the project shell,
 * built around the event stream. Every scenario here mirrors a behaviour the
 * pre-rebuild `deploy-ui.spec.ts` protected on `deployment-run-workspace.tsx`
 * and `build-transcript.tsx` — the selectors changed with the redesign, the
 * behaviours did not.
 */

test.use({ timezoneId: "UTC" })

// The fixture's `run` and `steps` are plain object literals, typed loosely by
// inference (`state: string` rather than the narrower `DeploymentRunState`).
// Widening them once here, rather than at every call site, is what lets
// `snapshot()`'s overrides stay a real `Partial<DeploymentEngineRun>`.
const run = fixtureRun as DeploymentEngineRun
const steps = fixtureSteps as unknown as DeploymentStep[]

function snapshot(
  overrides: Partial<DeploymentEngineRun> = {},
  stepList: DeploymentStep[] = steps,
) {
  return { run: { ...run, ...overrides }, steps: stepList }
}

test("renders the run identity, facts and release path for an active run", async ({ page }) => {
  await mockProject(page)
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(), ts: Date.now() }))
  })
  await page.goto("/deploy/7/runs/84")

  await expect(page.getByRole("heading", { name: "Deployment #1" })).toBeVisible()
  // The tab says which deployment of which project, not only "Deployments".
  await expect(page).toHaveTitle("Deployment #1 · api-production · Deployments · Just Dashboard")
  const identity = page.locator('[data-slot="run-identity"]')
  await expect(identity.getByText("Verifying", { exact: true })).toBeVisible()
  // Nothing stands above the identity line: the run's verbs sit on it beside
  // the state, and the way back to the project is the rail's panel and the
  // menu's Open project rather than an eyebrow.
  await expect(page.locator("[data-slot=page-context]")).toHaveCount(0)
  await expect(
    identity.getByRole("button", { name: "More actions for Deployment #1", exact: true }),
  ).toBeVisible()

  // The identity line: the source as its forge, the repository as the title
  // (the run recorded no commit), and the run as a sentence of facts.
  await expect(identity.getByText("acme/api", { exact: true })).toBeVisible()
  await expect(page.getByText("Production", { exact: true })).toBeVisible()
  await expect(identity.getByText("Deploy", { exact: true })).toBeVisible()
  await expect(page.getByText("by operator", { exact: true })).toBeVisible()
  await expect(page.getByText(/Sep 0?3, 2026/)).toBeVisible()
  await expect(page.getByText("main", { exact: true })).toBeVisible()
  await expect(identity.getByText("Running for", { exact: true })).toBeVisible()

  const path = page.getByRole("list", { name: "Release path" })
  await expect(path).toBeVisible()
  // The fixture's run plans no certificate: that stage is not part of it,
  // rather than waiting on it for ever.
  await expect(path.getByText("Not part of this run", { exact: true })).toHaveCount(1)
  // The sequence on /deploy/new ended when the project was created: a first
  // run is read like any other, with no spine claiming the screens before it.
  await expect(page.getByRole("list", { name: "Progress" })).toHaveCount(0)
  // The path lights the stage at work; no second caption names it again.
  await expect(path.locator('[aria-current="step"]')).toContainText("Verify")
  await expect(page.getByRole("status")).toHaveCount(0)
})

test("the run's own frozen commit renders beside its branch, sha and subject", async ({ page }) => {
  await mockProject(page)
  const commit = {
    sourceRevision: "a12bc34d56ef7890a1",
    metadata: { commit: { sha: "a12bc34d56ef7890a1", subject: "Fix checkout" } },
  }
  await page.route("**/api/v1/deploy/7/runs/84", (route) => json(route, snapshot(commit)))
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(commit), ts: Date.now() }))
  })
  await page.goto("/deploy/7/runs/84")
  await expect(page.getByText("a12bc34", { exact: true })).toBeVisible()
  await expect(page.getByText("Fix checkout", { exact: true })).toBeVisible()
})

test("build transcript formats chunks, dedupes by sequence, filters and copies", async ({
  page,
}) => {
  await mockProject(page)
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(), ts: Date.now() }))
    const event = {
      seq: 20,
      type: "step.log",
      runId: 84,
      stepId: 105,
      ts: now,
      data: {
        stream: "stdout",
        text: "Installing dependencies\r\n[33mWarning: optional cache unavailable[0m\nCache restore failed; continuing\nBuild complete\n",
        truncated: false,
      },
    }
    // The same event sent twice (identical seq) exercises dedupe by sequence.
    socket.send(
      JSON.stringify({
        type: "events",
        data: [
          event,
          event,
          { ...event, seq: 21, stepId: 110, data: { ...event.data, text: "GET /health 200\n" } },
        ],
        ts: Date.now(),
      }),
    )
  })
  await page.goto("/deploy/7/runs/84")

  const transcript = page.getByRole("group", { name: "Deployment transcript" })
  await expect(transcript.getByRole("listitem")).toHaveCount(5)
  // Each step's lines are a list of their own, under a rule naming the step
  // as the engine's read model names it.
  await expect(transcript.getByRole("list", { name: "Build", exact: true })).toBeVisible()
  await expect(
    transcript.getByRole("list", { name: "Readiness checks", exact: true }),
  ).toBeVisible()
  await expect(transcript).not.toContainText("")
  await expect(page.getByRole("combobox", { name: "Build log stage" })).toHaveText("All stages")

  await page.getByRole("textbox", { name: "Search build logs" }).fill("warning")
  await expect(transcript.getByRole("listitem")).toHaveCount(1)
  await page.getByRole("textbox", { name: "Search build logs" }).fill("")

  // The chip carries its count: "Errors 1".
  const errors = page.getByRole("button", { name: /^Errors/ })
  await expect(errors).toHaveText(/Errors\s*1/)
  await errors.click()
  await expect(transcript.getByRole("listitem")).toHaveCount(1)
  await expect(transcript).toContainText("Cache restore failed; continuing")
  await errors.click()

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
  await page.getByRole("button", { name: "Copy build logs" }).click()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(copied.split("\n")).toHaveLength(5)
})

test("the transcript resumes from the last sequence after a disconnect", async ({ page }) => {
  await mockProject(page)
  const connections: string[] = []
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    connections.push(socket.url())
    const after = Number(new URL(socket.url()).searchParams.get("after") ?? 0)
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(), ts: Date.now() }))
    if (after < 16) {
      socket.send(
        JSON.stringify({
          type: "events",
          data: [
            {
              seq: 16,
              type: "step.log",
              runId: 84,
              stepId: 110,
              ts: now,
              data: { stream: "stdout", text: "readiness attempt one\n", truncated: false },
            },
          ],
          ts: Date.now(),
        }),
      )
      setTimeout(() => void socket.close({ code: 1012, reason: "test reconnect" }), 100)
      return
    }
    socket.send(
      JSON.stringify({
        type: "events",
        data: [
          {
            seq: 17,
            type: "step.log",
            runId: 84,
            stepId: 110,
            ts: now,
            data: { stream: "stdout", text: "readiness recovered\n", truncated: false },
          },
        ],
        ts: Date.now(),
      }),
    )
  })

  await page.goto("/deploy/7/runs/84")
  const transcript = page.getByRole("group", { name: "Deployment transcript" })
  await expect(transcript.getByText("readiness attempt one", { exact: true })).toBeVisible()
  await expect(transcript.getByText("readiness recovered", { exact: true })).toBeVisible()
  await expect.poll(() => connections.length).toBeGreaterThanOrEqual(2)
  expect(new URL(connections.at(-1)!).searchParams.get("after")).toBe("16")
})

test("a resync event replaces the snapshot instead of merging into it", async ({ page }) => {
  await mockProject(page)
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(
      JSON.stringify({
        type: "snapshot",
        data: snapshot({ state: "running" }),
        ts: Date.now(),
      }),
    )
    const resyncedSteps = steps.map((step) => ({ ...step, state: "passed" as const }))
    socket.send(
      JSON.stringify({
        type: "events",
        data: [
          {
            seq: 200,
            type: "resync",
            runId: 84,
            ts: now,
            data: {
              oldestSeq: 200,
              snapshot: snapshot(
                { state: "succeeded", releaseId: 20, endedAt: now },
                resyncedSteps,
              ),
            },
          },
        ],
        ts: Date.now(),
      }),
    )
  })
  await page.goto("/deploy/7/runs/84")
  // Only reachable by replacing state wholesale: applyEvent's incremental path
  // has no case for "resync" and would have left the run "running".
  await expect(page.getByText("Your release is ready", { exact: true })).toBeVisible()
  const identity = page.locator('[data-slot="run-identity"]')
  await expect(identity.getByText("Ready", { exact: true })).toBeVisible()
})

test("a skip that removed a preview's route first is a row with its record, not only a reason", async ({
  page,
}) => {
  await mockProject(page)
  // A preview with no live release: cleanup skips the release, but only
  // after it removed the route and withdrew the address.
  const removal = steps.map((step) =>
    step.key === "retire_previous"
      ? {
          ...step,
          state: "skipped" as const,
          endedAt: now,
          evidence: {
            reason: "preview had no live release",
            routeRemoved: true,
            addressWithdrawn: true,
          },
        }
      : step.key === "record_release" || step.key === "notify"
        ? {
            ...step,
            state: "skipped" as const,
            endedAt: now,
            evidence: { reason: "nothing to record" },
          }
        : { ...step, state: "passed" as const, endedAt: now },
  )
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(
      JSON.stringify({
        type: "snapshot",
        data: snapshot({ state: "succeeded", operation: "preview_remove", endedAt: now }, removal),
        ts: Date.now(),
      }),
    )
  })
  await page.goto("/deploy/7/runs/84")
  const list = page.getByRole("list", { name: "Deployment steps" })
  const cleanup = list.getByRole("button", { name: /Retire previous release/ })
  await expect(cleanup).toContainText("preview had no live release")
  await cleanup.click()
  const record = page.getByRole("region", { name: "Retire previous release" })
  await expect(record.getByText("Route removed")).toBeVisible()
  await expect(record.getByText("Address withdrawn")).toBeVisible()
  // The bare skips stay lines beside their reasons.
  const skipped = page.getByRole("region", { name: "Skipped steps" })
  await expect(skipped.getByText("Record release", { exact: true })).toBeVisible()
  await expect(skipped.getByText("Retire previous release", { exact: true })).toHaveCount(0)
  await expect(list.getByRole("button", { name: /Record release/ })).toHaveCount(0)
})

test("Details shows the picked step's record, and only a step with output leads to the console", async ({
  page,
}) => {
  await mockProject(page)
  const withEvidence = steps.map((step) =>
    step.key === "backup_gate"
      ? { ...step, evidence: { reason: "no backup gate configured" } }
      : step.key === "release_task"
        ? { ...step, evidence: { task: "migrate", exitCode: 0 } }
        : step,
  )
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(
      JSON.stringify({ type: "snapshot", data: snapshot({}, withEvidence), ts: Date.now() }),
    )
    socket.send(
      JSON.stringify({
        type: "events",
        data: [
          {
            seq: 30,
            type: "step.log",
            runId: 84,
            stepId: 110,
            ts: now,
            data: { stream: "stdout", text: "readiness: GET /health 200\n", truncated: false },
          },
        ],
        ts: Date.now(),
      }),
    )
  })
  await page.goto("/deploy/7/runs/84")

  // No views to switch: the build logs and the details are both on the page.
  await expect(page.getByRole("group", { name: "Run views" })).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Build logs" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "Details" })).toBeVisible()
  const list = page.getByRole("list", { name: "Deployment steps" })
  await expect(list).toBeVisible()
  // The steps that ran are counted; the rest say why they are not rows.
  await expect(
    page.getByText("9 steps ran · 1 skipped · 5 still to run", { exact: true }),
  ).toBeVisible()
  // The rail is the release path read down: each stage the run includes.
  await expect(list.getByRole("list", { name: "Verify", exact: true })).toBeVisible()
  // Only steps that ran are rows: a stage whose steps have not started yet
  // is not drawn.
  await expect(list.getByRole("list", { name: "Route", exact: true })).toHaveCount(0)
  await expect(list.getByRole("button")).toHaveCount(9)

  // It opens on the step at work.
  const inspector = page.getByRole("region", { name: "Readiness checks" })
  await expect(inspector.getByRole("heading", { name: "Readiness checks" })).toBeVisible()
  await expect(list.getByRole("button", { name: /Readiness checks/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  // The newest lines it wrote stand in its record.
  await expect(
    page
      .getByRole("list", { name: "Readiness checks output" })
      .getByText("readiness: GET /health 200"),
  ).toBeVisible()

  // The skipped gate is a line under the steps beside its reason, which is
  // all it recorded, not a button onto an empty record.
  await expect(list.getByRole("button", { name: /Backup check/ })).toHaveCount(0)
  const skipped = page.getByRole("region", { name: "Skipped steps" })
  await expect(skipped.getByText("Backup check", { exact: true })).toBeVisible()
  await expect(skipped.getByText("no backup gate configured", { exact: true })).toBeVisible()
  // What the run has not reached is one line of names.
  await expect(page.getByRole("region", { name: "Steps still to run" })).toHaveText(
    /Smoke checks · Switch traffic/,
  )

  // A step that passed with no end recorded reads as done, not as a
  // duration measured to the present.
  await expect(list.getByRole("button", { name: /Resolve source/ })).toContainText("Done")

  // Picked, a step's evidence is facts; it wrote nothing to the build log,
  // so nothing offers the console.
  const task = list.getByRole("button", { name: /Release task/ })
  await task.click()
  await expect(task).toHaveAttribute("aria-pressed", "true")
  const record = page.getByRole("region", { name: "Release task" })
  await expect(record.getByText("migrate", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Build output", exact: true })).toHaveCount(0)

  const readiness = list.getByRole("button", { name: /Readiness checks/ })
  await readiness.focus()
  await page.keyboard.press("Enter")
  await page.getByRole("button", { name: "Build output", exact: true }).click()

  const stage = page.getByRole("combobox", { name: "Build log stage" })
  await expect(stage).toHaveText("Readiness checks")
  await expect(stage).toBeFocused()
  await expect(
    page
      .getByRole("group", { name: "Deployment transcript" })
      .getByText("readiness: GET /health 200"),
  ).toBeVisible()
})

test("Details draws what a step recorded as what each thing is", async ({ page }) => {
  await mockProject(page)
  const prepared = steps.map((step) =>
    step.key === "prepare_context"
      ? {
          ...step,
          evidence: {
            buildRoot: "/var/lib/just-dashboard/deployment-workspaces/run-20/source",
            prepared: {
              method: "recipe",
              recipe: "node",
              nodeVersion: "22 (recipe default)",
              toolchain: "bun 1.3.11 (packageManager)",
              dockerfileDigest: `sha256:${"307f9ed5".repeat(8)}`,
              dockerfilePreview: "FROM node:22-alpine AS build\nWORKDIR /app\nRUN bun install\n",
              buildArgv: ["docker", "buildx", "build", "--progress=plain", "."],
              baseImages: [
                { reference: "oven/bun:1.3.11-alpine", digest: `sha256:${"7e".repeat(32)}` },
              ],
            },
          },
        }
      : step,
  )
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot({}, prepared), ts: Date.now() }))
  })
  await page.goto("/deploy/7/runs/84")
  const list = page.getByRole("list", { name: "Deployment steps" })
  // The row says what the step concluded, and is drawn as the toolchain it chose.
  const row = list.getByRole("button", { name: /Prepare build context/ })
  await expect(row).toContainText("Node 22 · bun 1.3.11")
  await expect(row.locator('img[src="/logos/bun.svg"]')).toBeVisible()
  await row.click()

  const record = page.getByRole("region", { name: "Prepare build context" })
  // A version is drawn beside the product it is a version of.
  await expect(record.getByText("22 (recipe default)", { exact: true })).toBeVisible()
  // A digest is cut to what tells two apart, the whole of it a copy away.
  await expect(record.getByText("307f9ed5307f", { exact: true })).toBeVisible()
  await expect(record.getByRole("button", { name: "Copy dockerfile digest" })).toBeVisible()
  // The Dockerfile and the command are code, each with its own name.
  const dockerfile = record.locator("figure", { hasText: "Dockerfile" })
  await expect(dockerfile.getByText("WORKDIR", { exact: true })).toBeVisible()
  await expect(dockerfile.getByText("3 lines", { exact: true })).toBeVisible()
  const command = record.locator("figure", { hasText: "Command" })
  await expect(command.getByText("--progress=plain", { exact: true })).toBeVisible()
  // An image is its product.
  const images = record.getByRole("region", { name: "Base images" })
  await expect(images.getByText("oven/bun:1.3.11-alpine", { exact: true })).toBeVisible()

  // The record as it was kept stays one fold away.
  await record.getByText("Recorded evidence", { exact: true }).click()
  await expect(record.getByText('"buildRoot"', { exact: true })).toBeVisible()
})

test("a stage with no output says so instead of reporting a failed search", async ({ page }) => {
  await mockProject(page)
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(), ts: Date.now() }))
    socket.send(
      JSON.stringify({
        type: "events",
        data: [
          {
            seq: 31,
            type: "step.log",
            runId: 84,
            stepId: 105,
            ts: now,
            data: { stream: "stdout", text: "built\n", truncated: false },
          },
        ],
        ts: Date.now(),
      }),
    )
  })
  await page.goto("/deploy/7/runs/84")
  await page.getByRole("combobox", { name: "Build log stage" }).click()
  await page.getByRole("option", { name: "Check plan" }).click()
  await expect(page.getByText("Check plan wrote nothing to the build log.")).toBeVisible()
})

test("cancel requests cancellation and shows the toast and notice", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/runs/84/cancel", (route) =>
    json(route, { ...run, state: "cancelling", cancelRequested: true }),
  )
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(), ts: Date.now() }))
  })
  await page.goto("/deploy/7/runs/84")

  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(page.getByText("Cleanup progress remains visible on this page.")).toBeVisible()
  await expect(
    page.getByText("The current operation will stop safely and run its cleanup."),
  ).toBeVisible()
  const identity = page.locator('[data-slot="run-identity"]')
  await expect(identity.getByText("Cancelling", { exact: true })).toBeVisible()
})

test("retry navigates to the run it created", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/runs/84", (route) =>
    json(route, snapshot({ state: "failed", terminalCode: "build_failed" })),
  )
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(
      JSON.stringify({
        type: "snapshot",
        data: snapshot({ state: "failed", terminalCode: "build_failed" }),
        ts: Date.now(),
      }),
    )
  })
  await page.goto("/deploy/7/runs/84")
  await page.getByRole("button", { name: "Retry", exact: true }).click()
  await expect(page).toHaveURL(/\/deploy\/7\/runs\/85$/)
})

test("redeploy starts a new run from a succeeded live release", async ({ page }) => {
  const dashboard = await mockProject(page)
  const succeeded = { state: "succeeded" as const, releaseId: 20, endedAt: now }
  await page.route("**/api/v1/deploy/7/runs/84", (route) => json(route, snapshot(succeeded)))
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(succeeded), ts: Date.now() }))
  })
  await page.goto("/deploy/7/runs/84")
  await page.getByRole("button", { name: "Redeploy", exact: true }).click()
  await expect(page).toHaveURL(/\/deploy\/7\/runs\/88$/)
  expect(dashboard.actions()).toEqual(["redeploy"])
})

test("a terminal reason renders as a danger notice", async ({ page }) => {
  await mockProject(page)
  const failed = {
    state: "failed" as const,
    terminalCode: "health_gate_failed",
    terminalReason: "could not connect after 20 attempts",
    endedAt: now,
  }
  await page.route("**/api/v1/deploy/7/runs/84", (route) => json(route, snapshot(failed)))
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(failed), ts: Date.now() }))
  })
  await page.goto("/deploy/7/runs/84")
  // The reader's words first, the engine's code beside them as a literal.
  await expect(page.getByText("Health gate failed", { exact: true })).toBeVisible()
  await expect(page.getByText("health_gate_failed", { exact: true })).toBeVisible()
  await expect(page.getByText("could not connect after 20 attempts", { exact: true })).toBeVisible()
})

test("a failure leads to the step that failed", async ({ page }) => {
  await mockProject(page)
  const failed = {
    state: "failed" as const,
    terminalCode: "build_failed",
    terminalReason: "bun run build exited with status 1",
    endedAt: now,
  }
  const failedSteps = steps.map((step) =>
    step.key === "build_artifact" ? { ...step, state: "failed" as const } : step,
  )
  await page.route("**/api/v1/deploy/7/runs/84", (route) =>
    json(route, snapshot(failed, failedSteps)),
  )
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(
      JSON.stringify({ type: "snapshot", data: snapshot(failed, failedSteps), ts: Date.now() }),
    )
    socket.send(
      JSON.stringify({
        type: "events",
        data: [
          {
            seq: 40,
            type: "step.log",
            runId: 84,
            stepId: 105,
            ts: now,
            data: {
              stream: "stderr",
              text: 'error: script "build" exited with code 1\n',
              truncated: false,
            },
          },
        ],
        ts: Date.now(),
      }),
    )
  })
  await page.goto("/deploy/7/runs/84")

  // What broke, where in the run, and the lines of the step's output that
  // say why — in words, with no tile of the step beside them.
  const failure = page.getByRole("region", { name: "Why this deployment failed" })
  await expect(failure.getByText("Failed at", { exact: false })).toContainText("Build")
  await expect(failure.getByText("step 5 of 15", { exact: false })).toBeVisible()
  await expect(failure.locator("img")).toHaveCount(0)
  const output = failure.getByRole("list", { name: "Output from Build" })
  await expect(output.getByText('error: script "build" exited with code 1')).toBeVisible()
  // The error line is the one held out.
  await expect(output.locator('[aria-current="true"]')).toContainText("exited with code 1")

  // Details opens on it.
  await expect(page.getByRole("region", { name: "Build", exact: true })).toBeVisible()
  await expect(
    page.getByRole("list", { name: "Deployment steps" }).getByRole("button", { name: /^Build/ }),
  ).toHaveAttribute("aria-pressed", "true")

  await failure.getByRole("button", { name: "Show in build logs", exact: true }).click()
  await expect(page.getByRole("combobox", { name: "Build log stage" })).toHaveText("Build")
})

test("a rolled-back run names the release that stayed live then, not the one live now", async ({
  page,
}) => {
  await mockProject(page)
  // Its candidate was release #2, which replaced #1; #2 has gone live since
  // by another run, and the sentence is about this run's moment.
  const rolledBack = {
    state: "rolled_back" as const,
    candidateReleaseId: 20,
    terminalCode: "activation_failed",
    terminalReason: "The new release stopped answering during the switch.",
    endedAt: now,
  }
  await page.route("**/api/v1/deploy/7/runs/84", (route) => json(route, snapshot(rolledBack)))
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(rolledBack), ts: Date.now() }))
  })
  await page.goto("/deploy/7/runs/84")
  await expect(
    page.getByText("Rolled back — release #1 stayed live", { exact: true }),
  ).toBeVisible()
})

test("a cancelled run says why it stopped, and one never claimed was only queued", async ({
  page,
}) => {
  await mockProject(page)
  const cancelled = {
    state: "cancelled" as const,
    claimedAt: undefined,
    terminalReason: "Cancelled by operator",
    endedAt: "2026-09-03T12:00:40Z",
  }
  await page.route("**/api/v1/deploy/7/runs/84", (route) => json(route, snapshot(cancelled, [])))
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(cancelled, []), ts: Date.now() }))
  })
  await page.goto("/deploy/7/runs/84")
  await expect(page.getByText("Cancelled by operator", { exact: true })).toBeVisible()
  const identity = page.locator('[data-slot="run-identity"]')
  await expect(identity.getByText("Queued for", { exact: true })).toBeVisible()
  await expect(identity.getByText("never reached a build slot", { exact: true })).toBeVisible()
  await expect(identity.getByText("Took", { exact: true })).toHaveCount(0)
})

test("a finished run's release can be rolled back to from its own page", async ({ page }) => {
  await mockProject(page)
  const reread = Promise.withResolvers<void>()
  const environments: (string | null)[] = []
  await page.route("**/api/v1/deploy/7/operations*", async (route) => {
    environments.push(new URL(route.request().url()).searchParams.get("environment"))
    if (environments.length === 1) return json(route, healthyOperations)
    await reread.promise
    return json(route, { ...healthyOperations, releaseId: 19 })
  })
  const retained = { state: "succeeded" as const, releaseId: 19, endedAt: now }
  await page.route("**/api/v1/deploy/7/runs/84", (route) => json(route, snapshot(retained)))
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(retained), ts: Date.now() }))
  })
  await page.goto("/deploy/7/runs/84")
  await expect(page.getByText("Superseded — release #2 is live now", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "More actions for Deployment #1", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: /Compare with live/ })).toBeVisible()
  await page.getByRole("menuitem", { name: /Roll back to this release/ }).click()
  const dialog = page.getByRole("dialog", { name: "Roll back to release #1" })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText("api-production · Production")
  const domains = dialog.getByRole("region", { name: "Domains" })
  await expect(domains).toContainText("api.example.test")
  await expect(dialog.getByRole("button", { name: "Roll back", exact: true })).toBeEnabled()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await page.getByRole("button", { name: "More actions for Deployment #1", exact: true }).click()
  await page.getByRole("menuitem", { name: /Roll back to this release/ }).click()
  await expect.poll(() => environments).toEqual(["12", "12"])
  await expect(domains).toHaveText("Domains not confirmed")
  const answered = page.waitForResponse("**/api/v1/deploy/7/operations*")
  reread.resolve()
  await answered
  await expect(domains).toHaveText("Domains not confirmed")
})

test("a run links to its fixed comparison, which can return directly to that run", async ({
  page,
}) => {
  await mockProject(page)
  const retained = { state: "succeeded" as const, releaseId: 19, endedAt: now }
  await page.route("**/api/v1/deploy/7/runs/84", (route) => json(route, snapshot(retained)))
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(retained), ts: Date.now() }))
  })
  await page.goto("/deploy/7/runs/84")
  await page.getByRole("button", { name: "More actions for Deployment #1", exact: true }).click()
  const compare = page.getByRole("menuitem", { name: "Compare with live" })
  await expect(compare).toHaveAttribute(
    "href",
    "/deploy/7/deployments/compare?environment=12&from=19&to=20&run=84",
  )
  await compare.click()
  await expect(page.getByTitle("Release #1 compared with release #2")).toBeVisible()
  await page.locator('[data-slot=page-context] a[href="/deploy/7/runs/84"]').click()
  await expect(page).toHaveURL(/\/deploy\/7\/runs\/84$/)
})

test("visit and the ready block appear only when this run's release is the live one", async ({
  page,
}) => {
  await mockProject(page)
  const live = { state: "succeeded" as const, releaseId: 20, endedAt: now }
  await page.route("**/api/v1/deploy/7/runs/84", (route) => json(route, snapshot(live)))
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(live), ts: Date.now() }))
  })
  await page.goto("/deploy/7/runs/84")
  await expect(page.getByText("Your release is ready", { exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Visit", exact: true })).toHaveAttribute(
    "href",
    "https://api.example.test/",
  )
  // The fixture's plan carries a readiness check; nothing says otherwise.
  await expect(page.getByText(/without a readiness check/)).toHaveCount(0)

  // A release whose activation recorded that no readiness check gated it is
  // said to have gone live on nothing but having started — in the outcome,
  // with the way to add one, and on the Route stage's own line.
  const ungatedSteps = steps.map((step) =>
    step.key === "activate"
      ? {
          ...step,
          state: "passed" as const,
          evidence: {
            releaseId: 20,
            route: { name: "just-dashboard-env-12.conf" },
            readinessGated: false,
          },
        }
      : step,
  )
  await page.route("**/api/v1/deploy/7/runs/84", (route) =>
    json(route, snapshot(live, ungatedSteps)),
  )
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(
      JSON.stringify({ type: "snapshot", data: snapshot(live, ungatedSteps), ts: Date.now() }),
    )
  })
  await page.reload()
  await expect(page.getByText("Your release is ready", { exact: true })).toBeVisible()
  const outcome = page.getByRole("region", { name: "Outcome" })
  await expect(outcome.getByText(/Went live without a readiness check/)).toBeVisible()
  await expect(outcome.getByRole("link", { name: "Add one", exact: true })).toHaveAttribute(
    "href",
    "/deploy/7/settings/runtime#health-checks",
  )
  await expect(page.getByText(/no readiness check gated the cutover/).first()).toBeVisible()

  // A run whose release has since been superseded by a newer one gets a
  // different story entirely, and no Visit anywhere on the page.
  const superseded = { state: "succeeded" as const, releaseId: 19, endedAt: now }
  await page.route("**/api/v1/deploy/7/runs/84", (route) => json(route, snapshot(superseded)))
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(superseded), ts: Date.now() }))
  })
  await page.reload()
  await expect(page.getByText("Superseded — release #2 is live now", { exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Open project", exact: true })).toHaveAttribute(
    "href",
    "/deploy/7",
  )
  await expect(page.getByRole("link", { name: "Visit", exact: true })).toHaveCount(0)
})

test("a preview's run is live by its own environment and visited at the preview's address", async ({
  page,
}) => {
  await mockProject(page)
  const address = "https://host.tailnet.ts.net:21000"
  const previewRun = { state: "succeeded" as const, environmentId: 40, releaseId: 61, endedAt: now }
  await page.route("**/api/v1/deploy/7/runs/84", (route) => json(route, snapshot(previewRun)))
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(previewRun), ts: Date.now() }))
  })
  await page.route("**/api/v1/deploy/7/environments/40/releases*", (route) =>
    json(route, [
      {
        id: 61,
        projectId: 7,
        environmentId: 40,
        number: 1,
        runId: 84,
        state: "live",
        planRevision: 2,
        sourceRevision: "b1f8547",
        strategy: "blue_green",
        expectedDowntime: false,
        createdAt: now,
        activatedAt: now,
        pinned: false,
      },
    ]),
  )
  await page.route("**/api/v1/deploy/7/previews", (route) =>
    json(route, [
      {
        id: 3,
        triggerId: 5,
        providerRef: "4",
        environmentId: 40,
        environmentSlug: "pr-4",
        state: "open",
        updatedAt: now,
        number: 4,
        liveReleaseId: 61,
        address: { kind: "tailnet", url: address, port: 21000, published: true },
      },
    ]),
  )
  await page.goto("/deploy/7/runs/84")
  await expect(page.getByText("Your release is ready", { exact: true })).toBeVisible()
  await expect(page.getByText(/Superseded/)).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Visit", exact: true })).toHaveAttribute(
    "href",
    address,
  )
  await expect(page.getByRole("link", { name: address })).toBeVisible()
  // Redeploy would enqueue on production's terms; a preview is tested again from its pull request.
  await expect(page.getByRole("button", { name: "Redeploy" })).toHaveCount(0)
  await expect(page.locator('[data-slot="run-identity"]').getByText("PR 4")).toBeVisible()
})

test("a Stop that succeeded reads as stopped and offers Start, not as a deploy that went live", async ({
  page,
}, testInfo) => {
  await mockProject(page)
  const stop: Partial<DeploymentEngineRun> = {
    operation: "stop",
    state: "succeeded",
    releaseId: 20,
    slotClass: "light",
    endedAt: now,
    metadata: { targetReleaseId: 20 },
  }
  // A Stop plans three steps, the first of them start_candidate against the live release.
  const stopSteps = steps
    .filter((step) => ["start_candidate", "record_release", "notify"].includes(step.key))
    .map((step) => ({ ...step, state: "passed" as const, endedAt: now }))
  let readProject = { stopped: true, lastRun: { ...run, ...stop } }
  await page.route("**/api/v1/deploy/7?log=false", (route) =>
    route.request().method() === "GET"
      ? json(route, {
          project,
          running: false,
          deployment: { ...deployment, activeRun: undefined, ...readProject },
        })
      : route.fallback(),
  )
  await page.route("**/api/v1/deploy/7/runs/84", (route) => json(route, snapshot(stop, stopSteps)))
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(
      JSON.stringify({ type: "snapshot", data: snapshot(stop, stopSteps), ts: Date.now() }),
    )
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/deploy/7/runs/84")

  const identity = page.locator('[data-slot="run-identity"]')
  await expect(page.getByText("Your release is stopped", { exact: true })).toBeVisible()
  await expect(page.getByText("Your release is ready", { exact: true })).toHaveCount(0)
  await expect(identity.getByText("Stopped", { exact: true })).toBeVisible()
  await expect(identity.getByText("Ready", { exact: true })).toHaveCount(0)
  // The Stop's target is the live release it stopped, not one it rolls back to.
  await expect(page.getByText(/rolls back to/)).toHaveCount(0)
  const path = page.getByRole("list", { name: "Release path" })
  await expect(path.getByText("Stop", { exact: true })).toBeVisible()
  await expect(path.getByText("Start", { exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Redeploy", exact: true })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Visit", exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("run-stopped.png") })

  const details = page.getByRole("list", { name: "Deployment steps" })
  await expect(details.getByText("Stop live release", { exact: true })).toBeVisible()
  await expect(page.getByText("Start new release", { exact: true })).toHaveCount(0)

  // Start is the answer to Stopped, and it asks for a start run.
  const started = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      request.url().endsWith("/api/v1/deploy/7/environments/12/runs"),
  )
  await page.getByRole("button", { name: "Start", exact: true }).click()
  expect((await started).postDataJSON()).toEqual({ operation: "start" })
  await expect(page).toHaveURL(/\/deploy\/7\/runs\/88$/)

  // Once a newer run has started it again, the Stop says so rather than
  // "stopped" for ever, and offers no Start.
  readProject = { stopped: false, lastRun: { ...run, ...stop, id: 88, operation: "start" } }
  await page.goto("/deploy/7/runs/84")
  await expect(
    page.getByText("Started again since — release #2 is running", { exact: true }),
  ).toBeVisible()
  await expect(page.getByRole("button", { name: "Start", exact: true })).toHaveCount(0)
})

test("cancel disappears once activation begins, and a rolled-back run offers no retry", async ({
  page,
}) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/runs/84", (route) =>
    json(route, snapshot({ state: "activating" })),
  )
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(
      JSON.stringify({ type: "snapshot", data: snapshot({ state: "activating" }), ts: Date.now() }),
    )
  })
  await page.goto("/deploy/7/runs/84")
  await expect(page.getByRole("heading", { name: "Deployment #1" })).toBeVisible()
  // The engine answers 409 run_not_cancellable once activation starts;
  // isCancellable withholds the button rather than offer a press that fails.
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0)

  await page.route("**/api/v1/deploy/7/runs/84", (route) =>
    json(route, snapshot({ state: "rolled_back" })),
  )
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(
      JSON.stringify({
        type: "snapshot",
        data: snapshot({ state: "rolled_back" }),
        ts: Date.now(),
      }),
    )
  })
  await page.reload()
  await expect(page.getByRole("heading", { name: "Deployment #1" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0)
})

test("the success block waits for the project read, so it never flashes Superseded first", async ({
  page,
}) => {
  await mockProject(page)
  const live = { state: "succeeded" as const, releaseId: 20, endedAt: now }
  await page.route("**/api/v1/deploy/7/runs/84", (route) => json(route, snapshot(live)))
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(live), ts: Date.now() }))
  })
  // A deterministic gate rather than a timer: held open until the assertions
  // below have already checked the page while `project.data` is undefined.
  let releaseProject: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    releaseProject = resolve
  })
  await page.route("**/api/v1/deploy/7?log=false", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await gate
    await route.fallback()
  })

  await page.goto("/deploy/7/runs/84")
  await expect(page.getByRole("heading", { name: "Deployment #1" })).toBeVisible()
  await expect(page.getByText("Superseded", { exact: false })).toHaveCount(0)
  await expect(page.getByText("Your release is ready", { exact: true })).toHaveCount(0)

  releaseProject()
  await expect(page.getByText("Your release is ready", { exact: true })).toBeVisible()
})

test("is responsive from 390 to 1280 wide with no sideways scroll", async ({ page }, testInfo) => {
  await mockProject(page)
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(), ts: Date.now() }))
  })
  await page.setViewportSize({ width: 1280, height: 1000 })
  await page.goto("/deploy/7/runs/84")
  await expect(page.getByRole("combobox", { name: "Build log stage" })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("run-desktop.png"), fullPage: true })

  await page.setViewportSize({ width: 390, height: 900 })
  await expect(page.getByRole("heading", { name: "Deployment #1" })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath("run-mobile.png"), fullPage: true })

  // One pane at a time under the header, never boxes stacked in a scrolling
  // page: a running run opens on its logs, and the bar reaches the rest.
  const bar = page.getByRole("navigation", { name: "Deployment" })
  await expect(bar.getByRole("button")).toHaveText(["Logs", "Steps", "Step details"])
  await expect(bar.getByRole("button", { name: "Logs" })).toHaveAttribute("aria-current", "page")
  await expect(page.getByRole("list", { name: "Deployment steps" })).toHaveCount(0)
  const still = () =>
    page
      .locator("[data-workspace-shell-scroll]")
      .evaluate((node) => node.scrollHeight <= node.clientHeight)
  expect(await still()).toBe(true)
  // The panes are picked between the header and the pane: the screen's foot is
  // the app's own tab bar.
  const strip = (await bar.boundingBox())!
  const header = (await page.locator('[data-slot="run-identity"]').boundingBox())!
  const search = (await page.getByRole("textbox", { name: "Search build logs" }).boundingBox())!
  expect(strip.y).toBeGreaterThanOrEqual(header.y + header.height)
  expect(strip.y + strip.height).toBeLessThanOrEqual(search.y)

  await bar.getByRole("button", { name: "Steps" }).click()
  await page
    .getByRole("list", { name: "Deployment steps" })
    .getByRole("button")
    .first()
    .press("Enter")
  // A step picked is its own pane, with the steps out of the way.
  await expect(bar.getByRole("button", { name: "Step details", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )
  await expect(page.getByRole("list", { name: "Deployment steps" })).toBeHidden()
  await expect(page.locator("#run-details").getByRole("heading").first()).toBeFocused()
  expect(await still()).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

async function openPhoneConsole(page: Page) {
  await mockProject(page)
  const lines = (from: number, count: number) =>
    Array.from({ length: count }, (_, index) => ({
      seq: from + index,
      type: "step.log",
      runId: 84,
      stepId: 105,
      ts: now,
      data: { stream: "stdout", text: `build line ${from + index}\n`, truncated: false },
    }))
  let send: (count: number) => void = () => {}
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot(), ts: Date.now() }))
    socket.send(JSON.stringify({ type: "events", data: lines(100, 80), ts: Date.now() }))
    let next = 180
    send = (count) => {
      socket.send(JSON.stringify({ type: "events", data: lines(next, count), ts: Date.now() }))
      next += count
    }
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/deploy/7/runs/84")

  const transcript = page.getByRole("group", { name: "Deployment transcript" })
  const follow = page.getByRole("button", { name: "Follow", exact: true })
  const last = transcript.getByText("build line 179", { exact: true })
  await expect(last).toBeInViewport()
  await expect(follow).toHaveAttribute("aria-pressed", "true")

  // Lines can reflow after they arrive without the pane itself resizing.
  // Increase their height without depending on the timing of a font load.
  await transcript.evaluate((el) => {
    el.style.lineHeight = "36px"
  })
  await expect(last).toBeInViewport()
  return { transcript, follow, last, send }
}

test("on a phone the console follows reflowed lines until the reader pauses or scrolls up", async ({
  page,
}) => {
  const { transcript, follow, last, send } = await openPhoneConsole(page)

  // Pausing at the end must leave that line in view as output arrives.
  await follow.click()
  await expect(follow).toHaveAttribute("aria-pressed", "false")
  send(5)
  const next = transcript.getByText("build line 184", { exact: true })
  await expect(next).toBeAttached()
  await expect(last).toBeInViewport()
  await expect(next).not.toBeInViewport()
  await expect(follow).toHaveAttribute("aria-pressed", "false")
  await follow.click()
  await expect(next).toBeInViewport()

  // Reading earlier output survives both a new batch and a resize. Going
  // back to the end resumes following without another button press.
  await transcript.evaluate((el) => {
    el.parentElement!.scrollTop = 0
  })
  await expect(follow).toHaveAttribute("aria-pressed", "false")
  send(25)
  const newest = transcript.getByText("build line 209", { exact: true })
  await expect(newest).toBeAttached()
  await page.setViewportSize({ width: 360, height: 700 })
  await expect(transcript.getByText("build line 100", { exact: true })).toBeInViewport()
  await expect(follow).toHaveAttribute("aria-pressed", "false")
  await transcript.evaluate((el) => {
    const pane = el.parentElement!
    pane.scrollTop = pane.scrollHeight
  })
  await expect(follow).toHaveAttribute("aria-pressed", "true")
  await expect(newest).toBeInViewport()
})

test("on a phone the console keeps its place and its following while another stop is read", async ({
  page,
}) => {
  const { transcript, follow, last, send } = await openPhoneConsole(page)
  const header = page.locator("[data-slot=run-identity]")
  await expect(header.locator("[data-slot=identity-state]")).toBeInViewport({ ratio: 1 })
  const number = header.getByText(/^Deployment #\d+$/)
  await expect(number).toBeVisible()
  const row = (await header.locator("[data-slot=fact-line]").boundingBox())!
  const digits = (await number.boundingBox())!
  expect(digits.x).toBeGreaterThanOrEqual(row.x)
  expect(digits.x + digits.width).toBeLessThanOrEqual(row.x + row.width)
  const bar = page.getByRole("navigation", { name: "Deployment" })
  const search = page.getByRole("textbox", { name: "Search build logs" })
  const stage = page.getByRole("combobox", { name: "Build log stage" })
  await stage.click()
  await page.getByRole("option", { name: "Build", exact: true }).click()
  await expect(last).toBeInViewport({ ratio: 1 })
  await expect(follow).toHaveAttribute("aria-pressed", "true")
  await search.fill("line")

  // Read the steps while the build writes on.
  await bar.getByRole("button", { name: "Steps" }).click()
  await expect(page.getByRole("list", { name: "Deployment steps" })).toBeVisible()
  // The steps stand alone in the pane: no desk "Details" head over them.
  await expect(page.getByRole("heading", { name: "Details" })).toHaveCount(0)
  send(20)
  await expect(page.locator("#build-logs #build-line-199-0")).toBeAttached()
  await expect(transcript).toBeHidden()

  // Back on the logs: the search is still the reader's, and the console,
  // which was following, is at the line written while it was hidden.
  await bar.getByRole("button", { name: "Logs" }).click()
  await expect(search).toHaveValue("line")
  await expect(stage).toHaveText("Build")
  await expect(follow).toHaveAttribute("aria-pressed", "true")
  await expect(transcript.getByText("build line 199", { exact: true })).toBeInViewport()
})

test("a Railpack prepare step reads as what Railpack decided", async ({ page }, testInfo) => {
  await mockProject(page)
  const railpack = {
    version: "0.43.0",
    image: `ghcr.io/railwayapp/railpack-frontend:v0.43.0@sha256:${"35".repeat(32)}`,
    providers: ["node"],
    packages: [{ name: "node", requested: "lts", resolved: "24.22.0", source: "railpack default" }],
    steps: [
      { name: "packages:mise", commands: ["install mise packages: node"] },
      { name: "install", commands: ["mkdir -p /app/node_modules/.cache", "npm install"] },
    ],
    startCommand: "npm run start",
    images: [
      "ghcr.io/railwayapp/railpack-builder:mise-2026.10.14",
      "ghcr.io/railwayapp/railpack-runtime:mise-2026.10.14",
    ],
    secrets: ["API_TOKEN"],
    logs: [{ level: "warn", message: "No node package manager detected, using npm" }],
    success: true,
  }
  const prepared = steps.map((step) =>
    step.key === "prepare_context"
      ? {
          ...step,
          evidence: {
            buildRoot: "/var/lib/just-dashboard/deployment-workspaces/run-20/source",
            prepared: {
              method: "railpack",
              toolchain: "node 24.22.0 · railpack 0.43.0",
              dockerfile: ".just-dashboard/railpack-plan.json",
              buildArgv: [
                "docker",
                "buildx",
                "build",
                "--build-arg",
                `BUILDKIT_SYNTAX=${railpack.image}`,
                ".",
              ],
              railpack,
            },
          },
        }
      : step,
  )
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot({}, prepared), ts: Date.now() }))
  })
  await page.goto("/deploy/7/runs/84")
  await page
    .getByRole("list", { name: "Deployment steps" })
    .getByRole("button", { name: /Prepare build context/ })
    .click()
  const decided = page.getByRole("region", { name: "What Railpack decided" })
  await expect(decided.getByText("0.43.0", { exact: true })).toBeVisible()
  await expect(decided.getByText("Node.js", { exact: true })).toBeVisible()
  await expect(decided.getByText("No node package manager detected, using npm")).toBeVisible()
  await expect(
    decided.getByRole("region", { name: "Packages Railpack resolved" }).getByText("node 24.22.0"),
  ).toBeVisible()
  await expect(decided.getByRole("region", { name: "Railpack's plan" })).toContainText(
    "npm install",
  )
  await expect(decided.getByRole("region", { name: "Railpack's plan" })).toContainText(
    "npm run start",
  )
  await expect(
    decided.getByText("Railpack's builder, tagged by mise 2026.10.14", { exact: true }),
  ).toBeVisible()
  // Drawn once: the generic reading below leaves Railpack's record out.
  const record = page.getByRole("region", { name: "Prepare build context" })
  await expect(record.getByRole("region", { name: "Railpack", exact: true })).toHaveCount(0)

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.screenshot({ path: testInfo.outputPath("run-railpack-1280.png"), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath("run-railpack-390.png"), fullPage: true })
})

for (const width of [1280, 390]) {
  test(`a run that has written nothing yet shows the step it is at, lit, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockProject(page)
    await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
      socket.send(JSON.stringify({ type: "snapshot", data: snapshot(), ts: Date.now() }))
    })
    await page.goto("/deploy/7/runs/84")

    // The step at work, drawn as the steps rail draws it, with its name lit:
    // not a grey sentence in the middle of an empty pane.
    const waiting = page.locator('[data-slot="console-waiting"]')
    await expect(waiting.getByText("Readiness checks", { exact: true })).toBeVisible()
    await expect(waiting.getByText("Waiting for output", { exact: true })).toBeVisible()
    await expect(page.getByText("Waiting for build output.", { exact: false })).toHaveCount(0)
    // The mark stands over its words, in the middle of the console.
    const [mark, words, pane] = await Promise.all([
      waiting.locator('[data-slot="console-waiting-mark"]').boundingBox(),
      waiting.getByText("Readiness checks", { exact: true }).boundingBox(),
      waiting.boundingBox(),
    ])
    expect(Math.abs(mark!.x + mark!.width / 2 - (pane!.x + pane!.width / 2))).toBeLessThan(2)
    expect(mark!.y + mark!.height).toBeLessThanOrEqual(words!.y)
  })
}

test("a queued run with no step yet says once that it is waiting for a slot", async ({ page }) => {
  await mockProject(page)
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(
      JSON.stringify({
        type: "snapshot",
        data: snapshot({ state: "queued", claimedAt: undefined }, []),
        ts: Date.now(),
      }),
    )
  })
  await page.goto("/deploy/7/runs/84")
  // The page says why nothing has started, once, under the release path; the
  // console says only that it has nothing yet.
  await expect(page.getByRole("status")).toHaveText("Waiting for a build slot…")
  const waiting = page.locator('[data-slot="console-waiting"]')
  await expect(waiting.getByText("Waiting for output", { exact: true })).toBeVisible()
})

test("a finished run that kept no output says so, without the waiting mark", async ({ page }) => {
  await mockProject(page)
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
    socket.send(
      JSON.stringify({
        type: "snapshot",
        data: snapshot({ state: "succeeded", endedAt: now }),
        ts: Date.now(),
      }),
    )
  })
  await page.goto("/deploy/7/runs/84")
  await expect(page.getByText("No build output was retained for this run.")).toBeVisible()
  await expect(page.locator('[data-slot="console-waiting"]')).toHaveCount(0)
})

test.describe("short touch run", () => {
  test.use({ hasTouch: true, contextOptions: { reducedMotion: "reduce" } })

  test("at 200% text a stage can be chosen and its transcript read", async ({ page }) => {
    await mockProject(page)
    await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
      socket.send(JSON.stringify({ type: "snapshot", data: snapshot(), ts: Date.now() }))
      const line = {
        seq: 20,
        type: "step.log",
        runId: 84,
        stepId: 105,
        ts: now,
        data: { stream: "stdout", text: "compile\n", truncated: false },
      }
      socket.send(JSON.stringify({ type: "events", data: [line], ts: Date.now() }))
    })
    await page.setViewportSize({ width: 320, height: 770 })
    await page.goto("/deploy/7/runs/84")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const transcript = page.getByRole("group", { name: "Deployment transcript" })
    const line = transcript.getByText("compile", { exact: true })
    await expect(line).toBeVisible()
    expect((await transcript.boundingBox())!.height).toBeGreaterThan(120)
    const stage = page.getByRole("combobox", { name: "Build log stage" })
    await stage.tap()
    await page.getByRole("option", { name: "Build", exact: true }).tap()
    await expect(stage).toHaveText("Build")
    await line.scrollIntoViewIfNeeded()
    await expect(line).toBeInViewport()
  })

  test("turning upright dismisses Summary and preserves the next step choice", async ({ page }) => {
    await mockProject(page)
    await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
      socket.send(JSON.stringify({ type: "snapshot", data: snapshot(), ts: Date.now() }))
    })
    await page.setViewportSize({ width: 320, height: 420 })
    await page.goto("/deploy/7/runs/84")
    const bar = page.getByRole("navigation", { name: "Deployment" })
    const summary = bar.getByRole("button", { name: "Summary" })
    await expect(summary).toBeInViewport()
    const labels = bar.getByRole("button")
    await expect(labels).toHaveText(["Logs", "Steps", "Step details", "Summary"])
    expect(
      await labels.evaluateAll((nodes) => nodes.every((el) => el.scrollWidth <= el.clientWidth)),
    ).toBe(true)
    await bar.getByRole("button", { name: "Steps", exact: true }).tap()
    await summary.tap()
    await expect(page.getByRole("button", { name: "Back to steps" })).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(summary).toHaveCount(0)
    await page
      .getByRole("list", { name: "Deployment steps" })
      .getByRole("button", { name: /Readiness checks/ })
      .press("Enter")
    const heading = page.getByRole("heading", { name: "Readiness checks" })
    await expect(heading).toBeFocused()
    await page.setViewportSize({ width: 568, height: 320 })
    await expect(summary).toBeVisible()
    await expect(bar.getByRole("button", { name: "Step details" })).toHaveAttribute(
      "aria-current",
      "page",
    )
    await expect(heading).toBeInViewport()
    await summary.tap()
    await page.getByRole("button", { name: "Back to step details" }).tap()
    await expect(heading).toBeInViewport()
  })

  for (const [width, height] of [
    [844, 390],
    [568, 320],
  ]) {
    test(`the transcript, controls and run details stay usable at ${width}×${height}`, async ({
      page,
    }) => {
      await mockProject(page)
      const subject = "Fix checkout when the card network times out ".repeat(6).trim()
      const data = snapshot({ metadata: { commit: { sha: "a12bc34d56ef7890a1", subject } } })
      await page.route("**/api/v1/deploy/7/runs/84", (route) => json(route, data))
      let write = () => {}
      await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/84\/stream/, (socket) => {
        socket.send(JSON.stringify({ type: "snapshot", data, ts: Date.now() }))
        write = () =>
          socket.send(
            JSON.stringify({
              type: "events",
              data: [
                {
                  seq: 30,
                  type: "step.log",
                  runId: 84,
                  stepId: 110,
                  ts: now,
                  data: { stream: "stdout", text: "GET /health 200\n", truncated: false },
                },
              ],
              ts: Date.now(),
            }),
          )
      })
      const portrait = { width: 390, height: 844 }
      await page.setViewportSize(portrait)
      await page.goto("/deploy/7/runs/84")
      const bar = page.getByRole("navigation", { name: "Deployment" })
      const stop = (name: string) => bar.getByRole("button", { name, exact: true })
      await expect(bar.getByRole("button")).toHaveCount(3)
      await expect(page.locator("#build-logs").getByText("Live", { exact: true })).toBeVisible()

      await page.setViewportSize({ width, height })
      await expect(stop("Summary")).toBeInViewport()
      await expect(bar.getByRole("button")).toHaveText(["Logs", "Steps", "Step details", "Summary"])
      await expect(stop("Logs")).toHaveAttribute("aria-current", "page")
      await expect(page.getByRole("link", { name: "Back to deployments" })).toHaveAttribute(
        "href",
        "/deploy/7/deployments",
      )
      await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeInViewport()
      await expect(
        page.getByRole("button", { name: "More actions for Deployment #1" }),
      ).toBeInViewport()
      const waiting = page.locator("[data-slot=console-waiting]")
      await expect(waiting).toBeInViewport({ ratio: 1 })
      expect((await waiting.boundingBox())!.height).toBeGreaterThanOrEqual(width === 844 ? 140 : 80)
      await expect(waiting.getByText("Waiting for output")).toBeInViewport()
      const search = page.getByRole("textbox", { name: "Search build logs" })
      const stage = page.getByRole("combobox", { name: "Build log stage" })
      await expect(search).toBeInViewport({ ratio: 1 })
      await expect(stage).toBeInViewport({ ratio: 1 })
      if (width === 568) await page.getByRole("button", { name: "Build log options" }).tap()
      await expect(page.getByRole("button", { name: "Follow", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      )
      if (width === 568) await page.keyboard.press("Escape")

      write()
      const line = page
        .getByRole("group", { name: "Deployment transcript" })
        .getByText("GET /health 200")
      await expect(line).toBeInViewport()
      await search.fill("health")
      await stop("Summary").tap()
      await expect(stop("Summary")).toHaveAttribute("aria-current", "page")
      const title = page.locator("[data-slot=run-identity]").getByText(subject, { exact: true })
      await expect(title).toBeVisible()
      expect(await title.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      await expect(page.getByRole("list", { name: "Release path" })).toBeVisible()
      await page.getByRole("button", { name: "Back to logs" }).tap()
      await expect(search).toHaveValue("health")
      await expect(line).toBeInViewport()

      const row = page
        .getByRole("list", { name: "Deployment steps" })
        .getByRole("button", { name: /Readiness checks/ })
      const heading = page.getByRole("heading", { name: "Readiness checks" })
      await stop("Steps").tap()
      await row.tap()
      await expect(stop("Step details")).toHaveAttribute("aria-current", "page")
      await expect(heading).toBeInViewport()
      await expect(heading).toBeFocused()
      await page.getByRole("button", { name: "Back to steps" }).press("Enter")
      await expect(stop("Steps")).toHaveAttribute("aria-current", "page")
      await expect(row).toBeFocused()
      await expect(row).toBeInViewport()

      await stop("Step details").tap()
      await page.getByRole("button", { name: "Build output", exact: true }).tap()
      await expect(stop("Logs")).toHaveAttribute("aria-current", "page")
      await expect(stage).toHaveText("Readiness checks")
      await expect(line).toBeInViewport()
      await expect(bar).toBeInViewport({ ratio: 1 })
      expect(
        await page
          .locator("[data-slot=run-panes]")
          .evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBe(0)
      await page.setViewportSize(portrait)
      await expect(bar.getByRole("button")).toHaveCount(3)
      await expect(stage).toHaveText("Readiness checks")
      await expect(search).toHaveValue("health")
      await expect(line).toBeInViewport()
    })
  }
})
