import { expect, test, type Page } from "@playwright/test"
import { mockOperate } from "./database-operate-fixture"
import { ON, mockPooling } from "./database-pooling-fixture"
import { mockProject } from "./deploy-fixture"
import { mockGitHubRepo } from "./github-repo-fixture"
import { changeRead, holdRead, nextRound, slowly } from "./instant-fixture"
import { mockNetwork } from "./network-fixture"
import { overrides } from "./network-gateway-fixture"
import { mockSystemUsers } from "./system-users-fixture"

/**
 * The server answers while somebody is still at it: in the middle of a word, between two saves, or
 * with a review open. What they typed stays as they typed it (`lib/edits.ts`, `hooks/use-edits.ts`,
 * `useSettingDraft`), and nothing is asked about that is no longer there to be done.
 */

const saveBar = (page: Page) => page.getByRole("region", { name: "Save changes" })
const save = (page: Page) => saveBar(page).getByRole("button", { name: /^Save/ }).click()

/** Holds a write back until what this returns is called. The server answers it only then. */
async function holdWrite(page: Page, method: string, path: string) {
  let answer = () => {}
  const held = new Promise<void>((done) => (answer = done))
  await page.route(
    ({ pathname }) => pathname === `/api/v1${path}`,
    async (route) => {
      if (route.request().method() === method) await held
      await route.fallback()
    },
  )
  return answer
}

test("a field that passes through what it began from says what is typed in it", async ({
  page,
}) => {
  await mockSystemUsers(page)
  await page.goto("/system-users/user/ion?tab=settings")
  const most = page.locator("#aging-max")
  await slowly(most).toHaveValue("180")
  await most.press("End")
  await most.press("2")
  await expect(most).toHaveValue("1802")
  ;(
    await changeRead(page, "/system-users/ion", (user) => {
      user.aging.maxDays = 90
      user.aging.warnDays = 11
    })
  )()
  await nextRound(page)
  await slowly(page.locator("#aging-warn")).toHaveValue("11")
  await most.press("Backspace")
  await expect(most).toHaveValue("180")
  await most.press("5")
  await expect(most).toHaveValue("1805")
  await expect(saveBar(page)).toContainText("1 unsaved change")
  // Put back and left, it is no change any more and says what was saved meanwhile.
  await most.press("Backspace")
  await slowly(saveBar(page)).toHaveCount(0)
  await expect(most).toHaveValue("180")
  await most.blur()
  await expect(most).toHaveValue("90")
})

test("what was saved stands while the next one is saved, until it is read again", async ({
  page,
}) => {
  await mockGitHubRepo(page)
  await page.goto("/github/northwind/api?account=1&tab=settings")
  const about = page.locator("#repo-description")
  const site = page.locator("#repo-homepage")
  await slowly(about).toBeEditable()
  const asked: unknown[] = []
  page.on("request", (request) => {
    if (request.method() === "PATCH") asked.push(request.postDataJSON())
  })
  // The page's next read of it stays on its way for all of this.
  await holdRead(page, "/github/connections/1/repos/northwind/api", {})
  await about.fill("Saved first")
  await save(page)
  await expect.poll(() => asked).toEqual([{ description: "Saved first" }])
  await slowly(saveBar(page)).toHaveCount(0)
  await site.fill("https://second.example.com")
  await save(page)
  await expect.poll(() => asked.length).toBe(2)
  await slowly(saveBar(page)).toHaveCount(0)
  await expect(site).toHaveValue("https://second.example.com")
  await expect(about).toHaveValue("Saved first")
})

// One field is saved, and the next is typed into before the server has answered.
const SAVING: {
  name: string
  mock: (page: Page) => Promise<unknown>
  path: string
  write: { method: string; path: string }
  form: string
  first: { label: string; typed: string }
  then: { label: string; typed: string }
  /** What the read says once it is saved, for a fixture that keeps nothing. */
  keep?: (page: Page) => Promise<() => void>
}[] = [
  {
    name: "a pooler's settings",
    mock: (page) => mockPooling(page, { pooler: ON }),
    path: "/databases/1/settings/pooling",
    write: { method: "PUT", path: "/databases/1/pooler" },
    form: "Connection pooler",
    first: { label: "Pool size", typed: "35" },
    then: { label: "Max clients", typed: "320" },
  },
  {
    name: "a connection's labels",
    mock: (page) => mockOperate(page),
    path: "/databases/1/settings",
    write: { method: "PUT", path: "/databases/1" },
    form: "Connection labels",
    first: { label: "Name", typed: "Typed first" },
    then: { label: "Notes", typed: "Typed while it was saved" },
    keep: (page) =>
      changeRead(page, "/databases/", (list) => {
        list.find(({ id }: { id: number }) => id === 1).name = "Typed first"
      }),
  },
  {
    name: "a deployment's build",
    mock: (page) => mockProject(page, { normalized: true }),
    path: "/deploy/7/settings/build",
    write: { method: "PUT", path: "/deploy/7/environments/12/configuration" },
    form: "Build",
    first: { label: "Build command", typed: "bun run build:all" },
    then: { label: "Start command", typed: "bun run start:all" },
  },
]

for (const { name, mock, path, write, form, first, then, keep } of SAVING) {
  test(`what is typed while a save is on its way is still to be saved: ${name}`, async ({
    page,
  }) => {
    await mock(page)
    const asked: unknown[] = []
    page.on("request", (request) => {
      if (request.method() === write.method && request.url().endsWith(write.path))
        asked.push(request.postDataJSON())
    })
    await page.goto(path)
    const fields = page.getByRole("form", { name: form, exact: true })
    const one = fields.getByLabel(first.label, { exact: true })
    const other = fields.getByLabel(then.label, { exact: true })
    await slowly(one).toBeEditable()
    const answer = await holdWrite(page, write.method, write.path)
    await one.fill(first.typed)
    await save(page)
    await expect.poll(() => asked.length).toBe(1)
    await other.fill(then.typed)
    const answered = page.waitForResponse(
      (response) =>
        response.request().method() === write.method && response.url().endsWith(write.path),
    )
    ;(await keep?.(page))?.()
    answer()
    await answered
    await slowly(saveBar(page)).toContainText("1 unsaved change")
    await expect(other).toHaveValue(then.typed)
    await expect(one).toHaveValue(first.typed)
    await save(page)
    await expect.poll(() => JSON.stringify(asked[1] ?? "")).toContain(then.typed)
  })
}

test("a review of kernel settings closes when somebody else has set all of them", async ({
  page,
}) => {
  const mutations: { method: string; path: string; body: unknown }[] = []
  await mockNetwork(page, mutations, { overrides })
  await page.goto("/network/protection?tab=kernel")
  const retries = page.getByLabel("SYN-ACK retries", { exact: true })
  await slowly(retries).toBeEditable()
  await retries.fill("3")
  await save(page)
  const review = page.getByRole("dialog")
  await expect(review).toContainText("SYN-ACK retries")
  ;(
    await changeRead(page, "/network/protection", ({ settings }) => {
      settings.find(({ key }: { key: string }) => key === "net.ipv4.tcp_synack_retries").current =
        "3"
    })
  )()
  await nextRound(page)
  await slowly(page.getByText("Nothing left to apply")).toBeVisible()
  await expect(review).toHaveCount(0)
  await expect(saveBar(page)).toHaveCount(0)
  await expect(retries).toHaveValue("3")
  expect(mutations).toEqual([])
})
