import { expect, test, type Locator, type Page } from "@playwright/test"
import { N8N, mockContainerPage } from "./container-page-fixture"
import { mockProject } from "./deploy-fixture"
import { mockConfigViews } from "./fixtures/proxy/config-views"
import { json, slowly } from "./instant-fixture"
import { mockNetwork } from "./network-fixture"
import { overrides } from "./network-gateway-fixture"
import { mockProxy } from "./proxy-fixtures"
import { mockSystemUsers } from "./system-users-fixture"
import { jobs, mockWorkbench } from "./workbench-fixture"

/**
 * A form is sent by its Save and by Enter in a field of it, once each, and by nothing else that can
 * be pressed in it. A `Button` submits where it says so (`components/ui/button.tsx`), and a settings
 * form holds the button Enter presses, since its Save stands outside of it
 * (`components/settings/setting-card.tsx`). The command of a dialog stands in its footer and submits
 * the form by name, so Enter does what that command does, and nothing while it is held. A box that
 * searches sends no form around it (`keepFormUnsent` in `lib/keys.ts`).
 */

const saveBar = (page: Page) => page.getByRole("region", { name: "Save changes" })

/** Every change the page asks for, as it leaves. A preview is asked for while the field is typed in. */
function writes(page: Page): string[] {
  const sent: string[] = []
  page.on("request", (request) => {
    if (request.method() === "GET" || request.method() === "HEAD") return
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, "")
    if (path.endsWith("/preview")) return
    sent.push(`${request.method()} ${path} ${request.postData()}`)
  })
  return sent
}

const FORMS: {
  name: string
  mock: (page: Page) => Promise<unknown>
  path: string
  field: string
  typed: string
  sent: RegExp
}[] = [
  {
    name: "nginx's settings",
    mock: async (page) => {
      await mockProxy(page, { included: true })
      await mockConfigViews(page)
    },
    path: "/proxy/config?tab=settings",
    field: "#setting-client_max_body_size",
    typed: "64m",
    sent: /^PUT \/proxy\/settings .*"value":"64m"/,
  },
  {
    // Nothing in it can be pressed but its fields.
    name: "an account's profile",
    mock: (page) => mockSystemUsers(page),
    path: "/system-users/user/ion?tab=settings",
    field: "#profile-comment",
    typed: "Typed here",
    sent: /^PATCH \/system-users\/ion \{"comment":"Typed here"\}$/,
  },
]

for (const { name, mock, path, field, typed, sent } of FORMS)
  for (const [how, save] of [
    ["Enter in a field", (page: Page) => page.locator(field).press("Enter")],
    ["Save", (page: Page) => saveBar(page).getByRole("button", { name: /^Save/ }).click()],
  ] as const)
    test(`${how} sends ${name} once`, async ({ page }) => {
      await mock(page)
      const asked = writes(page)
      await page.goto(path)
      await slowly(page.locator(field)).toBeEditable()
      await page.locator(field).fill(typed)
      await expect(saveBar(page)).toContainText("1 unsaved change")
      await save(page)
      await slowly.poll(() => asked).toEqual([expect.stringMatching(sent)])
      // A second one would have left with the first.
      await expect(saveBar(page)).toHaveCount(0, { timeout: 15_000 })
      expect(asked).toHaveLength(1)
    })

test("Read again in nginx's settings reads, sends nothing and keeps what is typed", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockConfigViews(page)
  const asked = writes(page)
  await page.goto("/proxy/config?tab=settings")
  const field = page.locator("#setting-client_max_body_size")
  await slowly(field).toBeEditable()
  await field.fill("64m")
  await expect(saveBar(page)).toContainText("1 unsaved change")
  const read = page.waitForResponse(
    (answer) =>
      answer.url().includes("/api/v1/proxy/settings") && answer.request().method() === "GET",
  )
  await page.getByRole("button", { name: "Read again", exact: true }).click()
  await (await read).finished()
  await expect(field).toHaveValue("64m")
  await expect(saveBar(page)).toContainText("1 unsaved change")
  expect(asked).toEqual([])
})

test("a backup job is edited row by row and searched, and saved by neither", async ({ page }) => {
  await mockWorkbench(page)
  const job = { ...jobs[0], sources: ["/etc/nginx", "/srv/kept", "/srv/left"] }
  await page.route("**/api/v1/backups/1", (route) =>
    route.request().method() === "GET" ? json(route, job) : route.fallback(),
  )
  const asked = writes(page)
  await page.goto("/backups/1/edit")
  const folders = page.getByRole("list", { name: "Folders", exact: true })
  await slowly(folders).toContainText("/srv/left")
  await page.getByRole("button", { name: "Remove /srv/left", exact: true }).click()
  await expect(folders).not.toContainText("/srv/left")
  await expect(saveBar(page)).toContainText("1 unsaved change")
  const search = page.getByRole("textbox", { name: "Find something to back up" })
  await search.fill("nginx")
  await search.press("Enter")
  await expect(search).toHaveValue("nginx")
  await expect(folders).toContainText("/srv/kept")
  await expect(saveBar(page)).toContainText("1 unsaved change")
  expect(asked).toEqual([])
})

// The command stands outside of the form: in a dialog's footer, or as the page's Save.
const FOOTERS: {
  name: string
  mock: (page: Page) => Promise<unknown>
  path: string
  ask: (page: Page) => Promise<void>
  field: (page: Page) => Locator
  /** What the command is held by, and what sets it free. */
  held: string
  typed: string
  sent: RegExp
}[] = [
  {
    name: "a container's limits",
    mock: (page) => mockContainerPage(page),
    path: `/docker/containers/${N8N}?tab=usage`,
    ask: (page) => page.getByRole("button", { name: "Change limits" }).click(),
    field: (page) => page.getByRole("dialog").getByRole("textbox", { name: /Memory in MiB/ }),
    held: "2048",
    typed: "1024",
    sent: /^\w+ \/docker\/containers\/\w+\/resources \{"memoryMb":1024\}$/,
  },
  {
    name: "a group's number",
    mock: (page) => mockSystemUsers(page),
    path: "/system-users/groups/docker?tab=settings",
    ask: (page) => page.getByRole("button", { name: "Allow changes" }).click(),
    field: (page) => page.locator("#group-gid"),
    held: "",
    typed: "1988",
    sent: /^PATCH \/system-accounts\/groups\/docker .*"gid":1988/,
  },
  {
    name: "a staging environment",
    mock: async (page) => {
      await mockProject(page, { normalized: true, showcase: true })
      await page.route("**/api/v1/deploy/7/environments", (route) =>
        route.request().method() === "POST"
          ? json(route, { error: { code: "domain_taken", message: "Taken." } }, 409)
          : route.fallback(),
      )
    },
    path: "/deploy/7",
    ask: async (page) => {
      await page.getByRole("button", { name: "Deployment actions" }).click()
      await page.getByRole("menuitem", { name: "Add staging environment…" }).click()
    },
    field: (page) => page.getByRole("dialog").getByLabel("Branch"),
    held: "",
    typed: "next",
    sent: /^POST \/deploy\/7\/environments .*"ref":"next"/,
  },
]

for (const { name, mock, path, ask, field, held, typed, sent } of FOOTERS)
  test(`Enter sends ${name} once, and nothing while the command is held`, async ({ page }) => {
    await mock(page)
    const asked = writes(page)
    await page.goto(path)
    await ask(page)
    const at = field(page)
    await slowly(at).toBeEditable()
    await at.fill(held)
    await at.press("Enter")
    await at.fill(typed)
    await expect(at).toHaveValue(typed)
    await at.press("Enter")
    await slowly.poll(() => asked).toEqual([expect.stringMatching(sent)])
  })

test("Enter in the search of a form sends nothing of that form", async ({ page }) => {
  await mockNetwork(page, [], { overrides })
  const asked = writes(page)
  await page.goto("/network/protection")
  await page.getByRole("button", { name: "New blocklist" }).click()
  const sheet = page.getByRole("dialog")
  const search = sheet.getByRole("searchbox", { name: "Search countries" })
  await search.fill("china")
  await sheet.getByRole("checkbox", { name: /China/ }).click()
  await expect(sheet.getByRole("button", { name: "Make list" })).toBeEnabled()
  await search.fill("russia")
  await search.press("Enter")
  await expect(sheet.getByRole("checkbox", { name: /Russia/ })).toBeVisible()
  await expect(search).toHaveValue("russia")
  expect(asked).toEqual([])
  // The form is sent by its fields all the same.
  await sheet.getByRole("textbox", { name: "Name", exact: true }).press("Enter")
  await slowly.poll(() => asked).toEqual([expect.stringContaining('"countries":["cn"]')])
})
