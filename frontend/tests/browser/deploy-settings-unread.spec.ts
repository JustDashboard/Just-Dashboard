import { expect, test } from "@playwright/test"
import { mockProject, vulnerableScanReading } from "./deploy-fixture"
import { INTERNAL, json, leave, open, slowly } from "./instant-fixture"

/**
 * A settings form whose saved values could not be read. It used to fall back to the defaults: they
 * looked like what was saved, and Save would have sent every one of them with the one field
 * somebody changed. There is an error in its place, and the form once the values have been read.
 */

const scan = vulnerableScanReading()

const environment = (id: number, kind: string) => ({
  id,
  name: kind,
  slug: kind,
  kind,
  desiredRevision: 3,
  liveReleaseId: 20,
  createdAt: "2026-09-22T12:00:00Z",
})

/** Production, and the staging environment that what is promoted comes from. */
const ENVIRONMENTS = [environment(12, "production"), environment(13, "staging")]

const FORMS = [
  {
    what: "the scanning terms",
    path: "/deploy/7/settings/build",
    read: "vulnerabilities",
    section: "#vulnerabilities",
    saved: { ...scan, policy: { ...scan.policy, severityFloor: "CRITICAL" } },
    shows: "counting critical",
  },
  {
    what: "the rehearsal terms",
    path: "/deploy/7/settings/build",
    read: "rehearsal",
    section: "#rehearsal",
    saved: {
      enabled: true,
      connectionId: 5,
      whenUnavailable: "warn",
      restoreTimeoutSeconds: 900,
      maxBackupMb: 2048,
    },
    shows: "continues with a warning",
  },
  {
    what: "the rollback terms",
    path: "/deploy/7/settings/runtime",
    read: "rollback-watch",
    section: "#rollback-watch",
    saved: {
      policy: {
        keepWarm: true,
        windowSeconds: 2520,
        automatic: true,
        errorRateMargin: 5,
        latencyFactor: 2,
        minRequests: 20,
      },
      watch: null,
      preview: false,
    },
    shows: "42 minutes",
  },
  {
    what: "the promotion policy",
    path: "/deploy/7/settings/general",
    read: "git-watch",
    section: "#promotion",
    saved: {
      automatic: true,
      branch: "main",
      status: "watching",
      intervalSeconds: 5,
      policy: {
        automatic: true,
        watchInclude: [],
        watchExclude: [],
        revision: 1,
        promotionOnly: true,
      },
    },
    shows: "Promotions only",
  },
]

for (const { what, path, read, section, saved, shows } of FORMS) {
  for (const again of [false, true]) {
    const when = again ? "when its page is opened again" : "on a first visit"
    test(`${what}, unread ${when}, are not drawn from the defaults`, async ({ page }) => {
      await mockProject(page)
      // What is promoted comes from a staging environment.
      await page.route("**/api/v1/deploy/7/environments", (route) => json(route, ENVIRONMENTS))
      let down = !again
      await page.route(`**/api/v1/deploy/7/environments/12/${read}`, (route) =>
        route.request().method() !== "GET"
          ? route.fallback()
          : down
            ? json(route, INTERNAL, 500)
            : json(route, saved),
      )
      const form = page.locator(section)
      const fields = form.locator("input,button[role=switch],button[role=radio]")
      await page.goto(path)
      if (again) {
        await slowly(form).toContainText(shows)
        await leave(page)
        down = true
        await open(page, path)
      }
      await slowly(form.getByRole("alert")).toContainText(`Could not read ${what}`)
      await expect(fields).toHaveCount(0)

      down = false
      await form.getByRole("button", { name: "Try again" }).click()
      await slowly(form).toContainText(shows)
      await expect(fields.first()).toBeEnabled()
    })
  }
}

for (const width of [1440, 390])
  test(`a form takes its room before its values are read, at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    // Every one of them as it is before anybody changes it, which is what the room is made for.
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments", (route) => json(route, ENVIRONMENTS))
    for (const { path, read, section } of FORMS) {
      const answer = Promise.withResolvers<void>()
      await page.route(`**/api/v1/deploy/7/environments/12/${read}`, async (route) => {
        await answer.promise
        await route.fallback()
      })
      await page.goto(path)
      const form = page.locator(section)
      const bones = form.locator("[data-slot=skeleton-of]")
      await slowly(bones).toBeVisible()
      // Nothing of the defaults it is measured with can be read or reached.
      await expect(form.getByRole("switch")).toHaveCount(0)
      const room = (await form.boundingBox())!.height
      answer.resolve()
      await slowly(form.getByRole("switch").first()).toBeVisible()
      await expect(bones).toHaveCount(0)
      expect((await form.boundingBox())!.height, section).toBeCloseTo(room, 0)
    }
  })
