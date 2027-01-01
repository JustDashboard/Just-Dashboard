import { expect, test, type Page } from "@playwright/test"
import { mockOperate } from "./database-operate-fixture"
import { mockProject } from "./deploy-fixture"
import { mockDockerEngine } from "./docker-engine-fixture"
import { DOCKER_DISK } from "./docker-fixture"
import { mockConfigViews } from "./fixtures/proxy/config-views"
import { mockGitHubRepo } from "./github-repo-fixture"
import {
  type Answer,
  INTERNAL,
  changeRead,
  holdRead,
  json,
  leave,
  nextRound,
  open,
  slowly,
} from "./instant-fixture"
import { flowReport } from "./network-evidence-fixture"
import { mockNetwork } from "./network-fixture"
import { mockPM2 } from "./pm2-fixture"
import { mockProxy } from "./proxy-fixtures"
import { mockSystemUsers } from "./system-users-fixture"

/**
 * A page goes on reading while somebody types into it, and what it reads may have been changed by
 * somebody else. What was typed stays, what was not typed follows the server, and only the
 * difference is written (`hooks/use-edits.ts`). The same holds for a question that is open: it says
 * what the server has now, and waits for every read it is built from (`components/confirm-dialog.tsx`).
 */

const MB = 1024 * 1024
const GB = 1024 * MB

const saveBar = (page: Page) => page.getByRole("region", { name: "Save changes" })

/** A read nothing on the page asks for again: a write asks anew once its answer is this old. */
const IN_HAND_MS = 5000

const FORMS: {
  name: string
  mock: (page: Page) => Promise<unknown>
  path: string
  /** The field that is typed into here, and what into it. */
  field: string
  typed: string
  /** The read that has changed since, and how. */
  read: string
  change: (answer: Answer) => void
  /** What makes the page read it again. Left out, nothing does before the save. */
  again?: (page: Page) => Promise<void>
  /** The field somebody else has changed, and what it says then. */
  other?: { field: string; says: string | RegExp }
  sent: { method: string; path: string; body: unknown }
}[] = [
  {
    name: "an account's profile",
    mock: (page) => mockSystemUsers(page),
    path: "/system-users/user/ion?tab=settings",
    field: "#profile-comment",
    typed: "Typed here",
    read: "/system-users/ion",
    change: (user) => {
      user.shell = "/usr/bin/fish"
    },
    again: nextRound,
    other: { field: "#profile-shell", says: "/usr/bin/fish" },
    sent: { method: "PATCH", path: "/system-users/ion", body: { comment: "Typed here" } },
  },
  {
    name: "an account's password rules",
    mock: (page) => mockSystemUsers(page),
    path: "/system-users/user/ion?tab=settings",
    field: "#aging-warn",
    typed: "14",
    read: "/system-users/ion",
    change: (user) => {
      user.aging.maxDays = 30
    },
    again: nextRound,
    other: { field: "#aging-max", says: "30" },
    sent: {
      method: "PATCH",
      path: "/system-users/ion",
      body: { aging: { maxDays: 30, minDays: 0, warnDays: 14, inactiveDays: -1 } },
    },
  },
  {
    name: "an account's limits",
    mock: (page) => mockSystemUsers(page),
    path: "/system-users/user/ion?tab=settings",
    field: "#limit-memory",
    typed: "4",
    read: "/system-users/ion/limits",
    change: (limits) => {
      limits.cpuPercent = 150
    },
    sent: {
      method: "PUT",
      path: "/system-users/ion/limits",
      body: { cpuPercent: 150, memoryBytes: 4 * GB, tasks: 0 },
    },
  },
  {
    name: "the account defaults",
    mock: (page) => mockSystemUsers(page),
    path: "/system-users/defaults",
    field: "#defaults-length",
    typed: "12",
    read: "/system-accounts/defaults",
    change: (defaults) => {
      defaults.passwordMaxDays = 90
    },
    sent: {
      method: "PUT",
      path: "/system-accounts/defaults",
      body: expect.objectContaining({ minLength: 12, passwordMaxDays: 90 }),
    },
  },
  {
    name: "a repository's settings",
    mock: (page) => mockGitHubRepo(page),
    path: "/github/northwind/api?account=1&tab=settings",
    field: "#repo-description",
    typed: "Typed here",
    read: "/github/connections/1/repos/northwind/api",
    change: (repository) => {
      repository.homepage = "https://changed.example.com"
    },
    // The page reads it once, and again when it is refreshed: F5, which in a field is the browser's.
    again: async (page) => {
      await page.locator("#repo-description").blur()
      await page.keyboard.press("F5")
    },
    other: { field: "#repo-homepage", says: "https://changed.example.com" },
    sent: {
      method: "PATCH",
      path: "/github/connections/1/repos/northwind/api",
      body: { description: "Typed here" },
    },
  },
  {
    name: "nginx's settings",
    mock: async (page) => {
      await mockProxy(page, { included: true })
      await mockConfigViews(page)
    },
    path: "/proxy/config?tab=settings",
    field: "#setting-client_max_body_size",
    typed: "64m",
    read: "/proxy/settings",
    change: ({ settings }) => {
      settings.find(({ name }: { name: string }) => name === "worker_connections").value = "4096"
    },
    again: (page) => page.getByRole("button", { name: "Read again", exact: true }).click(),
    other: { field: "#setting-worker_connections", says: "4096" },
    sent: {
      method: "PUT",
      path: "/proxy/settings",
      body: { changes: [{ name: "client_max_body_size", value: "64m" }], reload: true },
    },
  },
]

for (const { name, mock, path, field, typed, read, change, again, other, sent } of FORMS) {
  test(`what is typed into ${name} outlasts a change by somebody else, and undoes none of it`, async ({
    page,
  }) => {
    await mock(page)
    const writes: { method: string; path: string; body: unknown }[] = []
    page.on("request", (request) => {
      const method = request.method()
      if (method !== "PUT" && method !== "PATCH") return
      const { pathname } = new URL(request.url())
      writes.push({
        method,
        path: pathname.replace(/^\/api\/v1/, ""),
        body: request.postDataJSON(),
      })
    })
    await page.goto(path)
    const edited = page.locator(field)
    await slowly(edited).toBeEditable()
    await edited.fill(typed)
    await expect(saveBar(page)).toContainText("1 unsaved change")
    ;(await changeRead(page, read, change))()
    if (again && other) {
      await again(page)
      await slowly
        .poll(() =>
          page
            .locator(other.field)
            .evaluate((at) => (at instanceof HTMLInputElement ? at.value : at.textContent)),
        )
        .toBe(other.says)
      await expect(edited).toHaveValue(typed)
      await expect(saveBar(page)).toContainText("1 unsaved change")
    } else await page.waitForTimeout(IN_HAND_MS)
    await saveBar(page).getByRole("button", { name: /^Save/ }).click()
    await slowly.poll(() => writes).toEqual([sent])
  })
}

// Each is read once, so nothing but a press asks for it again.
const ONCE = [
  {
    name: "an account's limits",
    path: "/system-users/user/ion?tab=settings",
    read: "/system-users/ion/limits",
    says: "Could not read the account's limits",
    form: (page: Page) => page.locator("#limit-memory"),
  },
  {
    name: "the accounts a group is made of",
    path: "/system-users/groups/docker?tab=members",
    read: "/system-users/",
    says: "Could not read this host's accounts",
    form: (page: Page) => page.locator("[data-slot=group-members]").getByRole("switch").first(),
  },
]

for (const { name, path, read, says, form } of ONCE) {
  test(`${name} say so when they could not be read, and are asked for again when told to`, async ({
    page,
  }) => {
    await mockSystemUsers(page)
    let failing = true
    await page.route(
      ({ pathname }) => pathname === `/api/v1${read}`,
      (route) => (failing ? json(route, INTERNAL, 500) : route.fallback()),
    )
    await page.goto(path)
    const error = page.getByText(says, { exact: true })
    await slowly(error).toBeVisible()
    await expect(form(page)).toHaveCount(0)
    failing = false
    await page.locator("main").getByRole("button", { name: "Try again" }).first().click()
    await slowly(form(page)).toBeEnabled()
    await expect(error).toHaveCount(0)
  })
}

const category = (items: number) => ({
  key: "containers",
  label: "Stopped containers",
  items,
  reclaimable: items * 100 * MB,
  recommended: true,
  destroys: false,
  cost: "They come back with the next deploy.",
  examples: [],
})

// The question stands open while somebody else changes what it says.
const QUESTIONS: {
  name: string
  mock: (page: Page) => Promise<unknown>
  path: string
  read: string
  change: (answer: Answer) => void
  ask: (page: Page) => Promise<void>
  before: string
  after: string
}[] = [
  {
    name: "what a cleanup removes",
    mock: async (page) => {
      await mockDockerEngine(page, {
        disk: { images: { ...DOCKER_DISK.images, reclaimable: 2 * GB } },
      })
      await page.route("**/api/v1/docker/cleanup/preview", (route) =>
        json(route, { categories: [category(1)] }),
      )
    },
    path: "/docker",
    read: "/docker/cleanup/preview",
    change: (preview) => {
      preview.categories = [category(4)]
    },
    ask: (page) => page.getByRole("button", { name: "Reclaim 100.0 MB" }).click(),
    before: "Stopped containers — 1 item, 100.0 MB",
    after: "Stopped containers — 4 items, 400.0 MB",
  },
  {
    name: "how often sockets are sampled",
    mock: (page) => mockNetwork(page, [], { overrides: { "/network/flows/": flowReport } }),
    path: "/network/flows",
    read: "/network/flows/",
    change: ({ settings }) => {
      settings.intervalSeconds = 300
    },
    ask: async (page) => {
      await page.getByRole("button", { name: "More recorder actions" }).click()
      await page.getByRole("menuitem", { name: "Sample interval and retention" }).click()
      await page.getByLabel("Retention (days)").fill("1")
      await page.getByRole("button", { name: "Review recording policy" }).click()
    },
    before: "Sample every 30 seconds and retain up to 1 days.",
    after: "Sample every 300 seconds and retain up to 1 days.",
  },
]

for (const { name, mock, path, read, change, ask, before, after } of QUESTIONS) {
  test(`a question that is open says ${name} as the server has it now`, async ({ page }) => {
    await mock(page)
    await page.goto(path)
    await ask(page)
    const question = page.getByRole("dialog")
    await expect(question).toContainText(before)
    ;(await changeRead(page, read, change))()
    await nextRound(page)
    await slowly(question).toContainText(after)
    await expect(question).not.toContainText(before)
  })
}

const runtime = {
  status: "available" as const,
  observedAt: new Date().toISOString(),
  services: [
    {
      containerId: "abc123",
      name: "web-live",
      releaseId: 20,
      liveRelease: true,
      state: "running",
      health: "healthy",
      imageId: "sha256:abc",
      stack: "jd-e12",
      service: "web",
    },
  ],
}

// What the question is about is a row of one read, while another of the page answers.
const RESTING: {
  name: string
  mock: (page: Page) => Promise<unknown>
  path: string
  read: string
  menu: string
  item: string
  button: string
}[] = [
  {
    name: "a stopped PM2 application",
    mock: (page) => mockPM2(page),
    path: "/processes/pm2/worker",
    read: "/pm2/",
    menu: "More for worker",
    item: "Delete from PM2",
    button: "Delete",
  },
  {
    name: "a site",
    mock: (page) => mockProxy(page, { included: true }),
    path: "/proxy/sites/app.example.com",
    read: "/proxy/vhosts",
    menu: "More actions for app.example.com",
    item: "Delete",
    button: "Delete and reload",
  },
  {
    name: "a project's service",
    mock: async (page) => {
      await mockProject(page, { normalized: true, runtime })
      await page.route("**/api/v1/docker/containers/", (route) => json(route, []))
      await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/stats\/stream/, () => {})
    },
    path: "/deploy/7/runtime",
    read: "/deploy/7",
    menu: "Actions for web-live",
    item: "Restart",
    button: "Restart",
  },
]

for (const { name, mock, path, read, menu, item, button } of RESTING) {
  test(`a question about ${name} waits for the read it is a row of`, async ({ page }) => {
    await mock(page)
    const more = page.getByRole("button", { name: menu, exact: true }).first()
    await page.goto(path)
    await slowly(more).toBeVisible()
    const said = await page.evaluate(
      (url) => fetch(url).then((res) => res.json()),
      `/api/v1${read}`,
    )
    await leave(page)
    // A proxy's answer, and none of the server's: the page goes on standing on what it remembers.
    ;(await holdRead(page, read, {}, 502))()
    await open(page, path)
    await slowly(more).toBeVisible()
    await more.click()
    await page.getByRole("menuitem", { name: item, exact: true }).click()
    const question = page.getByRole("dialog")
    const confirm = question.getByRole("button", { name: button, exact: true })
    await slowly(question.getByRole("status")).toContainText("The server has not answered since")
    await expect(confirm).toBeDisabled()

    ;(await holdRead(page, read, said))()
    // The page asks again by itself as well, and its answer may take the button away first.
    await question
      .getByRole("button", { name: "Try again" })
      .click({ timeout: 2000 })
      .catch(() => {})
    await slowly(confirm).toBeEnabled()
  })
}

test.describe("a Redis user that is changed while its rule is being edited", () => {
  const path = "/databases/4/access/worker?tab=settings"
  const commands = (page: Page) =>
    page.getByRole("form", { name: "The user's rule" }).getByLabel("Commands")
  const save = (page: Page) => saveBar(page).getByRole("button", { name: /^Save/ }).click()

  test("is given back no right that was taken from it", async ({ page }) => {
    const server = await mockOperate(page)
    const sent = () =>
      server.sent.filter((one) => one.request === "PUT 4/redis/acl/worker").map(({ body }) => body)
    await page.goto(path)
    await slowly(commands(page)).toHaveValue("+@read\n+@write")
    await commands(page).fill("+@read\n+@write\n+@hash")
    ;(
      await changeRead(page, "/databases/4/redis/acl", ({ users }) => {
        users[1].commands = ["-@all", "+@read"]
      })
    )()
    const round = page.waitForResponse("**/api/v1/databases/4/redis/acl")
    await nextRound(page)
    await round
    await expect(commands(page)).toHaveValue("+@read\n+@write\n+@hash")
    await save(page)
    await expect.poll(sent).toEqual([{ commands: ["+@read", "+@hash"] }])
  })

  test("is not guessed at where its rules are read in order", async ({ page }) => {
    const server = await mockOperate(page)
    const sent = () =>
      server.sent.filter((one) => one.request === "PUT 4/redis/acl/worker").map(({ body }) => body)
    await page.goto(path)
    await slowly(commands(page)).toHaveValue("+@read\n+@write")
    await commands(page).fill("+@read\n+@write\n+@hash")
    ;(
      await changeRead(page, "/databases/4/redis/acl", ({ users }) => {
        users[1].commands = ["-@all", "+@read", "+@write", "-set"]
      })
    )()
    await page.waitForTimeout(IN_HAND_MS)
    await save(page)
    const form = page.getByRole("form", { name: "The user's rule" })
    await slowly(form).toContainText("were changed since you began: -set added.")
    await expect(commands(page)).toHaveValue("+@read\n+@write\n+@hash")
    expect(sent()).toEqual([])
    // Said and looked at, what is typed is what is meant.
    await save(page)
    await expect.poll(sent).toEqual([{ commands: ["+@read", "+@write", "+@hash"] }])
  })
})
