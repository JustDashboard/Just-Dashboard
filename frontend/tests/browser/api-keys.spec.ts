import { expect, test, type Locator, type Page } from "@playwright/test"
import { keyTokens, mockKeys } from "./api-keys-fixture"
import { risen } from "./risen"
import { expectTextFits } from "./text-fit"
import { expectPressBox } from "./press-box"

const rows = (page: Page) => page.locator("#keys [data-slot=choice-row]")
const mayLeave = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))

async function chooseResult(page: Page, query: string, label: string) {
  await page.keyboard.press("Control+k")
  const search = page.getByRole("dialog", { name: "Command palette" })
  const input = search.getByRole("combobox", { name: "Search dashboard" })
  await input.fill(query)
  await expect(search.getByRole("option", { selected: true })).toContainText(label)
  await input.press("Enter")
  await expect(search).toHaveCount(0)
}

async function holdKeyCreation(page: Page) {
  let release!: () => void
  const wait = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/tokens/", async (route) => {
    if (route.request().method() === "POST") await wait
    return route.fallback()
  })
  return release
}

async function action(page: Page, name: string, label: string) {
  await page.getByRole("button", { name: `More actions for ${name}` }).click()
  await page.getByRole("menuitem", { name: label, exact: true }).click()
}

test("search and usage filters narrow keys, including owner names and inactive prefixes", async ({
  page,
}) => {
  await mockKeys(page)
  await page.goto("/account/keys")
  await expect(rows(page)).toHaveCount(4)
  await page.getByRole("combobox", { name: "Sort keys" }).click()
  await page.getByRole("option", { name: "Expiring first" }).click()
  await expect(rows(page).first()).toContainText("github-actions")
  await page
    .getByRole("group", { name: "Show", exact: true })
    .getByRole("button", { name: /Unused for 30 days/ })
    .click()
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page)).toContainText("ansible")
  await page.getByRole("button", { name: "Clear filters" }).click()
  await page.getByRole("textbox", { name: "Search keys" }).fill("Maria readonly")
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page)).toContainText("grafana")
  await page.getByRole("button", { name: /^Yours/ }).click()
  await expect(rows(page)).toHaveCount(0)
  await page.getByRole("button", { name: "Clear filters" }).click()
  await page.getByRole("textbox", { name: "Search keys" }).fill("0000abcd")
  await expect(page.getByRole("button", { name: "Hide inactive keys" })).toBeVisible()
  await expect(page.locator("[data-slot=choice-row]", { hasText: "old-laptop" })).toBeVisible()
})

test("history folds inactive keys and record deletion is distinct from revocation", async ({
  page,
}) => {
  const { calls } = await mockKeys(page)
  await page.goto("/account/keys")
  await expect(page.locator("[data-slot=choice-row]", { hasText: "old-laptop" })).toHaveCount(0)
  await page.getByRole("button", { name: "Show inactive keys" }).click()
  await action(page, "old-laptop", "Delete record")
  const dialog = page.getByRole("dialog", { name: "Delete key record" })
  await expect(dialog).toContainText("The audit trail is kept")
  await dialog.getByRole("button", { name: "Cancel" }).click()
  expect(calls).toHaveLength(0)
  await action(page, "old-laptop", "Delete record")
  await page.getByRole("dialog").getByRole("button", { name: "Delete record", exact: true }).click()
  await expect(page.locator("[data-slot=choice-row]", { hasText: "old-laptop" })).toHaveCount(0)
  expect(calls).toEqual([{ method: "DELETE", path: "/tokens/4/record", body: undefined }])
  await action(page, "github-actions", "Revoke key")
  await expect(page.getByRole("dialog")).toContainText("Its record stays in history")
  await page.getByRole("dialog").getByRole("button", { name: "Revoke", exact: true }).click()
  await expect(rows(page)).toHaveCount(3)
  await expect(page.locator("[data-slot=choice-row]", { hasText: "github-actions" })).toContainText(
    "revoked",
  )
  expect(calls.at(-1)?.path).toBe("/tokens/1")
})

test("replacement keeps the old key until the new secret is copied and revocation confirmed", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const { calls } = await mockKeys(page)
  await page.goto("/account/keys")
  await action(page, "github-actions", "Replace key")
  const editor = page.getByRole("dialog", { name: "Replace API key" })
  await expect(editor.getByLabel("Name", { exact: true })).toHaveValue("github-actions")
  await expect(editor).toContainText("keeps working until you revoke it")
  await expect(editor.getByRole("radio", { name: /^Administrator/ })).toHaveCount(0)
  await editor.getByRole("button", { name: "Create replacement" }).click()
  const secret = page.getByRole("dialog", { name: "Your new key" })
  await expect(secret).toContainText("vpsd_synthetic_key_101")
  await expect(secret).toContainText("previous key still works")
  expect(calls).toHaveLength(1)
  expect(calls[0].body).toEqual({ name: "github-actions", role: "limited", ttlDays: 90 })
  const copy = secret.getByRole("button", { name: "Copy key", exact: true })
  await expect(copy).toBeFocused()
  await copy.click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("vpsd_synthetic_key_101")
  await secret.getByRole("button", { name: "Revoke previous key" }).click()
  const confirmation = page.getByRole("dialog", { name: "Revoke previous key", exact: true })
  await expect(confirmation).toContainText("vpsd_ab12cd34")
  await confirmation.getByRole("button", { name: "Cancel" }).click()
  await expect(secret.getByRole("button", { name: "Revoke previous key" })).toBeFocused()
  await page.keyboard.press("Escape")
  const back = secret.getByRole("button", { name: "Go back" })
  await expect(back).toBeFocused()
  await expect(secret).toContainText("Closing this dialog keeps both keys working")
  await expect(secret.getByRole("button", { name: "Revoke previous key" })).toHaveCount(0)
  await back.click()
  await expect(copy).toBeFocused()
  expect(calls).toHaveLength(1)
  await secret.getByRole("button", { name: "Revoke previous key" }).click()
  await page
    .getByRole("dialog", { name: "Revoke previous key", exact: true })
    .getByRole("button", { name: "Revoke previous key" })
    .click()
  await expect(secret).toContainText("Previous key is inactive")
  await expect(secret).toContainText("vpsd_synthetic_key_101")
  await expect(copy).toBeFocused()
  await expect(secret.getByRole("button", { name: "Revoke previous key" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(back).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(copy).toBeFocused()
  expect(calls.at(-1)?.path).toBe("/tokens/1")
  await secret.getByRole("button", { name: "I have saved it", exact: true }).click()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(page.getByText("vpsd_synthetic_key_101", { exact: true })).toHaveCount(0)
})

test("replacing a metrics-only key makes another metrics-only key, never a wider one", async ({
  page,
}) => {
  const minutes = (ago: number) => new Date(Date.now() - ago * 60_000).toISOString()
  const { calls } = await mockKeys(page, "admin", [
    {
      id: 7,
      userId: 1,
      name: "prometheus",
      prefix: "vpsd_77aa88bb",
      role: "readonly",
      scope: "metrics.read",
      createdAt: minutes(60 * 24 * 12),
      lastUsedAt: minutes(2),
      revoked: false,
    },
  ])
  await page.goto("/account/keys")
  await expect(rows(page)).toContainText("metrics only")
  await action(page, "prometheus", "Replace key")
  const editor = page.getByRole("dialog", { name: "Replace API key" })
  await expect(editor).toContainText("Reads database metrics only")
  await expect(editor).not.toContainText("Read-only")
  await editor.getByRole("button", { name: "Create replacement" }).click()
  expect(calls[0].body).toEqual({ name: "prometheus", scope: "metrics.read", ttlDays: 90 })
  const secret = page.getByRole("dialog", { name: "Your new key" })
  await expect(secret).toContainText("/api/v1/metrics/databases")
  await expect(secret).not.toContainText("/api/v1/system/host")
})

test("replacing an MCP key makes another MCP key for the same databases, at its role", async ({
  page,
}) => {
  const mcpKey = {
    id: 8,
    userId: 1,
    name: "claude-code",
    prefix: "vpsd_88cc99dd",
    role: "limited" as const,
    scope: "mcp" as const,
    createdAt: new Date(Date.now() - 86_400_000).toISOString(),
    revoked: false,
    connections: [
      { connectionId: 1, access: "write" as const },
      { connectionId: 2, access: "read" as const },
      { connectionId: 7, access: "read" as const },
    ],
  }
  const { calls } = await mockKeys(page, "limited", [mcpKey])
  await page.goto("/account/keys")
  await expect(rows(page)).toContainText("MCP only")
  await action(page, "claude-code", "Replace key")
  const editor = page.getByRole("dialog", { name: "Replace API key" })
  await expect(editor).toContainText("Opens the MCP endpoint only")
  await editor.getByRole("button", { name: "Create replacement" }).click()
  // The replacement first reads which databases a key can still be given.
  await expect
    .poll(() => calls[0])
    .toEqual({
      method: "POST",
      path: "/tokens/mcp",
      // blog, protected since, is left behind: no MCP key reaches it.
      body: {
        name: "claude-code",
        role: "limited",
        ttlDays: 90,
        connections: [
          { connectionId: 1, access: "write" },
          { connectionId: 7, access: "read" },
        ],
        // The deployments as the key had them: none.
        deployments: "",
        deploymentIds: [],
        operations: false,
      },
    })
  const secret = page.getByRole("dialog", { name: "Your new key" })
  await expect(secret).toContainText("claude mcp add --transport http just-dashboard")
  await expect(secret).toContainText("/api/v1/mcp")
})

test("an MCP key replaced by an owner who can no longer change a database only reads", async ({
  page,
}) => {
  const { calls } = await mockKeys(page, "readonly", [
    {
      id: 8,
      userId: 1,
      name: "cursor",
      prefix: "vpsd_88cc99dd",
      role: "readonly",
      scope: "mcp",
      createdAt: new Date(Date.now() - 86_400_000).toISOString(),
      revoked: false,
      connections: [{ connectionId: 1, access: "write" }],
    },
  ])
  await page.goto("/account/keys")
  await action(page, "cursor", "Replace key")
  await page
    .getByRole("dialog", { name: "Replace API key" })
    .getByRole("button", { name: "Create replacement" })
    .click()
  await expect
    .poll(() => calls[0]?.body)
    .toEqual({
      name: "cursor",
      role: "readonly",
      ttlDays: 90,
      connections: [{ connectionId: 1, access: "read" }],
      deployments: "",
      deploymentIds: [],
      operations: false,
    })
})

test("an MCP key narrowed to chosen deployments is replaced by one narrowed to the same", async ({
  page,
}) => {
  const { calls } = await mockKeys(page, "admin", [
    {
      id: 8,
      userId: 1,
      name: "claude-code",
      prefix: "vpsd_88cc99dd",
      role: "admin",
      scope: "mcp",
      createdAt: new Date(Date.now() - 86_400_000).toISOString(),
      revoked: false,
      connections: [],
      deployments: "deploy",
      deploymentIds: [3, 8],
      operations: true,
    },
  ])
  await page.goto("/account/keys")
  await action(page, "claude-code", "Replace key")
  await page
    .getByRole("dialog", { name: "Replace API key" })
    .getByRole("button", { name: "Create replacement" })
    .click()
  await expect
    .poll(() => calls[0]?.body)
    .toEqual({
      name: "claude-code",
      role: "admin",
      ttlDays: 90,
      connections: [],
      deployments: "deploy",
      deploymentIds: [3, 8],
      operations: true,
    })
})

test("an administrator makes a deploy key for chosen deployments and is shown how jd uses it", async ({
  page,
}) => {
  const { calls } = await mockKeys(page, "admin", [])
  await page.goto("/account/keys")
  await page.getByRole("button", { name: "New key" }).click()
  const dialog = page.getByRole("dialog", { name: "New API key" })
  await dialog.getByLabel("Name", { exact: true }).fill("ci-shop")
  await dialog.getByRole("radio", { name: /^Deploy key/ }).click()
  // The role cards give way to what the key reaches, and what it never does.
  await expect(dialog.getByRole("radio", { name: /^Administrator/ })).toHaveCount(0)
  // Both kinds stay on screen, so the reader can still go back to the other one.
  await expect(dialog.getByRole("radio", { name: /^API key/ })).toBeVisible()
  await expect(dialog.getByRole("radio", { name: /^Deploy key/ })).toBeChecked()
  await expect(dialog.getByRole("region", { name: /It can.t/ })).toContainText("never a value")
  await expect(dialog.getByRole("region", { name: /It can.t/ })).toContainText("credentials")
  await expect(dialog).toContainText("change only in the dashboard")
  await dialog.getByRole("radio", { name: "Only these" }).click()
  const create = dialog.getByRole("button", { name: "Create key", exact: true })
  await expect(create).toBeDisabled()
  await dialog.getByRole("checkbox", { name: /status-page/ }).click()
  await dialog.getByRole("checkbox", { name: /^shop/ }).click()
  await dialog.getByRole("radio", { name: "30 days", exact: true }).click()
  await create.click()
  const secret = page.getByRole("dialog", { name: "Your new key" })
  await expect(secret).toContainText(/jd login https?:\/\/\S+ --key vpsd_synthetic_key_101/)
  await expect(secret.getByRole("link", { name: "download jd" })).toHaveAttribute(
    "href",
    "/api/v1/cli/jd",
  )
  const openapi = secret.getByRole("link", { name: "OpenAPI description" })
  await expect(openapi).toHaveAttribute("href", "/api/v1/deploy/openapi.json")
  // Following it must not leave the dialog that shows the secret once.
  await expect(openapi).toHaveAttribute("target", "_blank")
  expect(calls).toEqual([
    {
      method: "POST",
      path: "/tokens/deploy",
      body: { name: "ci-shop", ttlDays: 30, deploymentIds: [3, 8] },
    },
  ])
  await secret.getByRole("button", { name: "I have saved it", exact: true }).click()
  const made = rows(page).filter({ hasText: "ci-shop" })
  await expect(made).toContainText("deploy only")
  await expect(made).toContainText("2 deployments")
})

test("a deploy key for every deployment is sent with no list", async ({ page }) => {
  const { calls } = await mockKeys(page, "admin", [])
  await page.goto("/account/keys")
  await page.getByRole("button", { name: "New key" }).click()
  const dialog = page.getByRole("dialog", { name: "New API key" })
  await dialog.getByLabel("Name", { exact: true }).fill("github-actions")
  await dialog.getByRole("radio", { name: /^Deploy key/ }).click()
  await expect(dialog.getByRole("radio", { name: "Every deployment" })).toBeChecked()
  await dialog.getByRole("button", { name: "Create key", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "Your new key" })).toContainText("jd login")
  expect(calls[0]).toEqual({
    method: "POST",
    path: "/tokens/deploy",
    body: { name: "github-actions", ttlDays: 90, deploymentIds: [] },
  })
  await page.getByRole("button", { name: "I have saved it", exact: true }).click()
  await expect(rows(page).filter({ hasText: "github-actions" })).toContainText("every deployment")
})

test("only an administrator is offered a deploy key", async ({ page }) => {
  await mockKeys(page, "limited", [])
  await page.goto("/account/keys")
  await page.getByRole("button", { name: "New key" }).click()
  const dialog = page.getByRole("dialog", { name: "New API key" })
  await expect(dialog.getByRole("radio", { name: /^Limited/ })).toBeVisible()
  await expect(dialog.getByRole("radio", { name: /^Deploy key/ })).toHaveCount(0)
  await expect(dialog).not.toContainText("jd")
})

test("replacing a deploy key makes another deploy key for the same deployments", async ({
  page,
}) => {
  const { calls } = await mockKeys(page, "admin", [
    {
      id: 9,
      userId: 1,
      name: "ci-shop",
      prefix: "vpsd_99ee00ff",
      role: "admin",
      scope: "deploy",
      deploymentIds: [3],
      createdAt: new Date(Date.now() - 86_400_000).toISOString(),
      revoked: false,
    },
  ])
  await page.goto("/account/keys")
  await expect(rows(page)).toContainText("deploy only")
  await expect(rows(page)).toContainText("1 deployment")
  await action(page, "ci-shop", "Replace key")
  const editor = page.getByRole("dialog", { name: "Replace API key" })
  await expect(editor).toContainText("Reaches the same deployments")
  await expect(editor.getByRole("radio", { name: /^Deploy key/ })).toHaveCount(0)
  await expect(editor.getByRole("radio", { name: /^Administrator/ })).toHaveCount(0)
  await editor.getByRole("button", { name: "Create replacement" }).click()
  await expect
    .poll(() => calls[0])
    .toEqual({
      method: "POST",
      path: "/tokens/deploy",
      body: { name: "ci-shop", ttlDays: 90, deploymentIds: [3] },
    })
  await expect(page.getByRole("dialog", { name: "Your new key" })).toContainText("jd login")
})

test("the first key survives refresh and a dismissal attempt until the owner has saved it", async ({
  page,
}) => {
  const { calls } = await mockKeys(page, "admin", [])
  await page.goto("/account/keys")
  await page.getByRole("button", { name: "New key" }).click()
  await page.getByLabel("Name", { exact: true }).fill("first key")
  await page.getByRole("radio", { name: "7 days", exact: true }).click()
  await page.getByRole("button", { name: "Create key", exact: true }).click()
  await expect(rows(page)).toHaveCount(1)
  await expect(page.getByRole("dialog", { name: "Your new key" })).toContainText(
    "vpsd_synthetic_key_101",
  )
  expect(calls[0].body).toEqual({ name: "first key", role: "readonly", ttlDays: 7 })
  const result = page.getByRole("dialog", { name: "Your new key" })
  const copy = result.getByRole("button", { name: "Copy key" })
  await expect(copy).toBeFocused()
  expect(await mayLeave(page)).toBe(false)
  await page.mouse.click(4, 4)
  const stay = result.getByRole("button", { name: "Go back" })
  await expect(stay).toBeFocused()
  await expect(result.getByRole("alert")).toHaveText("Close? The API key is not shown again.")
  await expect(result.getByText("vpsd_synthetic_key_101", { exact: true })).toBeVisible()
  await stay.click()
  await expect(copy).toBeFocused()
  await page.getByRole("button", { name: "I have saved it", exact: true }).click()
  await expect(page.getByRole("button", { name: "New key" })).toBeFocused()
  expect(await mayLeave(page)).toBe(true)
  await page.getByRole("button", { name: "New key" }).click()
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("")
  await expect(page.getByRole("dialog")).not.toContainText("vpsd_synthetic_key_101")
})

test("Search cannot navigate or run a command over the only copy of a key", async ({ page }) => {
  const { calls } = await mockKeys(page)
  const signOuts: string[] = []
  page.on("request", (request) => {
    if (request.url().includes("/auth/logout")) signOuts.push(request.url())
  })
  await page.goto("/account/keys")
  await action(page, "github-actions", "Replace key")
  await page.getByRole("button", { name: "Create replacement" }).click()
  const result = page.getByRole("dialog", { name: "Your new key" })
  const value = result.getByText("vpsd_synthetic_key_101", { exact: true })
  await expect(value).toBeVisible()
  for (const [query, label] of [
    ["page: Sessions", "Sessions"],
    ["command: Sign out", "Sign out"],
  ]) {
    await chooseResult(page, query, label)
    await expect(page).toHaveURL(/\/account\/keys$/)
    await expect(result.getByRole("alert")).toHaveText("Close? The API key is not shown again.")
    await expect(value).toBeVisible()
    const stay = result.getByRole("button", { name: "Go back" })
    await expect(stay).toBeFocused()
    await stay.click()
    await expect(result.getByRole("button", { name: "Copy key" })).toBeFocused()
  }
  await result.getByRole("button", { name: "I have saved it" }).click()
  await expect(result).toHaveCount(0)
  await expect(page).toHaveURL(/\/account\/keys$/)
  await chooseResult(page, "page: Sessions", "Sessions")
  await expect(page).toHaveURL(/\/account\/sessions$/)
  expect(signOuts).toEqual([])
  expect(calls.map((call) => call.method)).toEqual(["POST"])
})

test("failed replacement keeps the old key and an editable form", async ({ page }) => {
  const { calls } = await mockKeys(page)
  await page.route("**/api/v1/tokens/", async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    return route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "internal", message: "Could not create key" } }),
    })
  })
  await page.goto("/account/keys")
  await action(page, "github-actions", "Replace key")
  await page.getByRole("button", { name: "Create replacement" }).click()
  await expect(page.getByText("Could not create the key", { exact: true })).toBeVisible()
  await expect(page.getByRole("dialog", { name: "Replace API key" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Create replacement" })).toBeEnabled()
  expect(await mayLeave(page)).toBe(true)
  await page.keyboard.press("Escape")
  expect(calls).toHaveLength(0)
  await expect(rows(page).filter({ hasText: "github-actions" })).toContainText("expires")
})

test("pending creation cannot close, submit twice or leave through Search", async ({ page }) => {
  const { calls } = await mockKeys(page)
  const release = await holdKeyCreation(page)
  await page.goto("/account/keys")
  await page.getByRole("button", { name: "New key" }).click()
  await page.getByLabel("Name", { exact: true }).fill("pending key")
  await page.getByRole("button", { name: "Create key", exact: true }).click()
  await expect(page.getByRole("button", { name: "Create key", exact: true })).toBeDisabled()
  await expect(
    page.getByRole("dialog").getByRole("radio", { name: /^Administrator/ }),
  ).toBeDisabled()
  try {
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog", { name: "New API key" })).toBeVisible()
    expect(await mayLeave(page)).toBe(false)
    await chooseResult(page, "page: Sessions", "Sessions")
    await expect(page).toHaveURL(/\/account\/keys$/)
    await expect(page.getByRole("button", { name: "Create key", exact: true })).toBeDisabled()
  } finally {
    release()
  }
  await expect(page.getByRole("dialog", { name: "Your new key" })).toContainText(
    "vpsd_synthetic_key_101",
  )
  expect(calls).toHaveLength(1)
})

test("Back and Forward wait for key creation and acknowledgement without replacing history", async ({
  page,
}) => {
  const { calls } = await mockKeys(page)
  await page.goto("/account/sessions?entry=before")
  await expect(page.getByText("Signed in nowhere else.")).toBeVisible()
  await chooseResult(page, "page: API keys", "API keys")
  await expect(rows(page)).toHaveCount(4)
  await chooseResult(page, "page: Sessions", "Sessions")
  await expect(page).toHaveURL(/\/account\/sessions$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/account\/keys$/)
  // A busy dialog gives no visible answer to Back. Wait for the browser to
  // actually attempt the step before checking that the owner stayed mounted.
  const traverse = (direction: "back" | "forward") =>
    page.evaluate(
      (direction) =>
        new Promise<void>((resolve) => {
          const nav = (window as typeof window & { navigation: EventTarget }).navigation
          nav.addEventListener("navigate", () => requestAnimationFrame(() => resolve()), {
            once: true,
          })
          if (direction === "back") history.back()
          else history.forward()
        }),
      direction,
    )
  const release = await holdKeyCreation(page)
  await page.getByRole("button", { name: "New key" }).click()
  await page.getByLabel("Name", { exact: true }).fill("held key")
  const create = page.getByRole("button", { name: "Create key", exact: true })
  const directions = ["back", "forward"] as const
  try {
    await create.click()
    await expect(create).toBeDisabled()
    for (const direction of directions) {
      await traverse(direction)
      await expect(page).toHaveURL(/\/account\/keys$/)
      await expect(create).toBeDisabled()
    }
  } finally {
    release()
  }
  const result = page.getByRole("dialog", { name: "Your new key" })
  const value = result.getByText("vpsd_synthetic_key_101", { exact: true })
  await expect(value).toBeVisible()
  for (const direction of directions) {
    await traverse(direction)
    const stay = result.getByRole("button", { name: "Go back" })
    await expect(stay).toBeFocused()
    await expect(page).toHaveURL(/\/account\/keys$/)
    await expect(value).toBeVisible()
    await stay.click()
  }
  await result.getByRole("button", { name: "I have saved it" }).click()
  await expect(result).toHaveCount(0)
  await page.goForward()
  await expect(page).toHaveURL(/\/account\/sessions$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/account\/keys$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/account\/sessions\?entry=before$/)
  expect(calls.map((call) => call.method)).toEqual(["POST"])
})

test("read-only owners can replace keys within their role but cannot delete records", async ({
  page,
}) => {
  await mockKeys(page, "readonly")
  await page.goto("/account/keys")
  await action(page, "github-actions", "Replace key")
  await expect(page.getByRole("dialog")).toContainText(
    "Changes nothing, but reads every file as root, saved secrets included",
  )
  await expect(page.getByRole("dialog").getByText("Start and stop", { exact: true })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Show inactive keys" }).click()
  await page.getByRole("button", { name: "More actions for old-laptop" }).click()
  await expect(page.getByRole("menuitem", { name: "Delete record" })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Replace key" })).toBeVisible()
})

test("an administrator cannot mint a replacement as a different owner", async ({ page }) => {
  await mockKeys(page)
  await page.goto("/account/keys")
  await page.getByRole("button", { name: "More actions for grafana" }).click()
  await expect(page.getByRole("menuitem", { name: "Replace key" })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Revoke key" })).toBeVisible()
})

test("search and the key menu work from the keyboard", async ({ page }) => {
  const { calls } = await mockKeys(page)
  await page.goto("/account/keys")
  await page.getByRole("textbox", { name: "Search keys" }).focus()
  await page.keyboard.type("ansible")
  await expect(rows(page)).toHaveCount(1)
  const menu = page.getByRole("button", { name: "More actions for ansible" })
  await menu.focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("menuitem", { name: "Replace key" })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("dialog", { name: "Replace API key" })).toBeVisible()
  await expect(page.getByLabel("Name", { exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  expect(calls).toHaveLength(0)
})

test("a failed record deletion leaves the record and confirmation available", async ({ page }) => {
  await mockKeys(page)
  await page.route("**/api/v1/tokens/4/record", (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "token_active", message: "Revoke this key first." } }),
    }),
  )
  await page.goto("/account/keys")
  await page.getByRole("button", { name: "Show inactive keys" }).click()
  await action(page, "old-laptop", "Delete record")
  await page.getByRole("dialog").getByRole("button", { name: "Delete record", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "Delete key record" })).toBeVisible()
  await expect(page.getByText("Delete key record failed", { exact: true })).toBeVisible()
  await expect(page.locator("[data-slot=choice-row]", { hasText: "old-laptop" })).toBeAttached()
})

/** Between the page's edges once it has arrived: a phone's sheet slides in from
 * the right, so a box read on the way is past the edge it comes to rest at. */
async function expectInside(dialog: Locator, width: number) {
  const box = async () => (await dialog.boundingBox())!
  await expect
    .poll(async () => {
      const { x, width: across } = await box()
      return x + across
    })
    .toBeLessThanOrEqual(width)
  expect((await box()).x).toBeGreaterThanOrEqual(0)
}

for (const width of [390, 1280, 1720]) {
  test(`key management fits at ${width} with reachable actions and dialogs`, async ({ page }) => {
    await mockKeys(
      page,
      "admin",
      keyTokens.map((token) =>
        token.id === 2
          ? { ...token, name: "backup-cron-with-a-long-recognisable-name-for-this-server" }
          : token,
      ),
    )
    await page.setViewportSize({ width, height: 1000 })
    await page.goto("/account/keys")
    await page.getByRole("button", { name: "Show inactive keys" }).click()
    await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false)
    await action(page, "github-actions", "Replace key")
    const modal = page.getByRole("dialog", { name: "Replace API key" })
    await expect(modal.getByRole("button", { name: "Create replacement" })).toBeInViewport()
    await expectInside(modal, width)
    await page.keyboard.press("Escape")
    // The deploy key's form — two kinds, a checklist and two lists — fits too.
    await page.getByRole("button", { name: "New key" }).click()
    const creating = page.getByRole("dialog", { name: "New API key" })
    await creating.getByRole("radio", { name: /^Deploy key/ }).click()
    await creating.getByRole("radio", { name: "Only these" }).click()
    await expect(creating.getByRole("checkbox", { name: /status-page/ })).toBeVisible()
    await expectInside(creating, width)
    expect(
      await creating.evaluate((node) =>
        [...node.querySelectorAll("*")].some(
          (child) =>
            child.scrollWidth > child.clientWidth + 1 &&
            getComputedStyle(child).overflowX === "auto",
        ),
      ),
    ).toBe(false)
  })
}

test("closing a dialog hands the keyboard back to what opened it", async ({ page }) => {
  await mockKeys(page)
  await page.goto("/account/keys")
  const focused = () =>
    page.evaluate(() => {
      const el = document.activeElement
      return el === document.body ? "body" : (el?.getAttribute("aria-label") ?? el?.textContent)
    })

  // A dialog opened by a button. It has no Radix trigger, so the keyboard was
  // left on the page's body and the next Tab began at the top of the sidebar.
  const create = page.getByRole("button", { name: "New key" })
  await create.focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("dialog", { name: "New API key" })).toBeVisible()
  await expect(page.getByLabel("Name", { exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(create).toBeFocused()

  // A confirmation opened from a row's menu. The item that opened it is gone
  // with its menu; the menu's own button gets the keyboard back.
  const more = page.getByRole("button", { name: "More actions for github-actions" })
  await more.focus()
  await page.keyboard.press("Enter")
  await page.getByRole("menuitem", { name: "Revoke key", exact: true }).focus()
  await page.keyboard.press("Enter")
  const confirmation = page.getByRole("dialog")
  await expect(confirmation).toContainText("Its record stays in history")
  await page.keyboard.press("Escape")
  await expect(confirmation).toHaveCount(0)
  await expect.poll(focused).toBe("More actions for github-actions")

  // Cancel is the same way out as Escape.
  await page.keyboard.press("Enter")
  await page.getByRole("menuitem", { name: "Revoke key", exact: true }).focus()
  await page.keyboard.press("Enter")
  await confirmation.getByRole("button", { name: "Cancel" }).click()
  await expect(confirmation).toHaveCount(0)
  await expect.poll(focused).toBe("More actions for github-actions")
})

/**
 * In use counts the keys, and each key is a card of one height, as the
 * Users page draws an account.
 */
for (const width of [1280, 390, 320]) {
  test(`In use counts the matching key cards of one height at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockKeys(page)
    await page.goto("/account/keys")
    await expect(rows(page)).toHaveCount(4)
    await risen(page)
    await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)

    const line = page.locator("[data-slot=host-identity]")
    await expect(line).toHaveAttribute("data-layout", "project")
    await expect(line.getByText("API keys", { exact: true })).toBeVisible()
    const symbol = line.locator('[data-icon="api-key"]')
    await expect(symbol).toBeVisible()
    const box = (await symbol.boundingBox())!
    // The glyph takes 55% of its tile: 40px at a desk, 32px on a phone.
    expect(box.width).toBeCloseTo(width < 640 ? 17.6 : 22, 0)
    expect(box.height).toBeCloseTo(box.width)
    await expect(line).toContainText("1 expiring")
    const inUse = page.locator("#keys [data-slot=panel-header]")
    await expect(inUse).toContainText("4 keys")
    await expect(line).toContainText("2 limited")
    await expect(line).toContainText("2 read-only")
    await expect(line).toContainText("2 revoked or expired")
    await expect(page.getByRole("button", { name: "New key" })).toHaveCount(1)
    await expect(line.getByRole("button", { name: "New key" })).toBeVisible()
    const filters = page.getByRole("group", { name: "Show", exact: true })
    if (width < 640) {
      const trigger = filters.getByRole("button", { name: "Filters" })
      const yours = inUse.getByRole("button", { name: /^Yours\s*3$/ })
      await expect(trigger).toBeInViewport({ ratio: 1 })
      await expect(yours).toBeInViewport({ ratio: 1 })
      expect((await yours.boundingBox())!.y).toBeCloseTo((await trigger.boundingBox())!.y, 0)
      const search = page.getByRole("textbox", { name: "Search keys" })
      const sort = page.getByRole("combobox", { name: "Sort keys" })
      expect((await sort.boundingBox())!.width).toBeCloseTo((await search.boundingBox())!.width, 0)
      await yours.click()
      await expect(inUse).toContainText("3 of 4 keys")
      await trigger.click()
      await page.getByRole("menuitemradio", { name: /Expiring soon/ }).click()
      await expect(filters.getByRole("button")).toHaveAccessibleName("Expiring soon")
      await expect(yours).toHaveAttribute("aria-pressed", "true")
    } else {
      await filters.getByRole("button", { name: /Expiring soon/ }).click()
    }
    await expect(inUse).toContainText("1 of 4 keys")
    await expect(rows(page)).toHaveCount(1)
    await page.getByRole("button", { name: "Clear filters" }).click()
    await expect(rows(page)).toHaveCount(4)

    // A key somebody else holds carries their face, one never used says so, and each is as
    // tall as the next: the list is read down its edges.
    const boxes = await rows(page).evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect()
        return { y: box.y, height: Math.round(box.height) }
      }),
    )
    expect(new Set(boxes.map((box) => box.height)).size).toBe(1)
    const pitch = boxes[1].y - boxes[0].y
    for (let index = 2; index < boxes.length; index += 1) {
      expect(boxes[index].y - boxes[index - 1].y).toBe(pitch)
    }
    // A card opens nothing: it carries no arrow and no control of its own but its menu.
    const first = rows(page).first()
    await expect(first.getByRole("button")).toHaveCount(1)
    await expect(first.getByRole("button", { name: /^More actions for / })).toBeVisible()

    // The history's cards are the same cards.
    await page.getByRole("button", { name: "Show inactive keys" }).click()
    const spent = page.locator("[data-slot=choice-row]", { hasText: "old-laptop" })
    await expect(spent).toBeVisible()
    expect(Math.round((await spent.boundingBox())!.height)).toBe(boxes[0].height)

    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false)
  })
}

test("large filters keep their counts and selected mark on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await mockKeys(page)
  await page.goto("/account/keys")
  const filter = page.getByRole("group", { name: "Show", exact: true }).getByRole("button")
  await filter.click()
  const unused = page.getByRole("menuitemradio", { name: /Unused for 30 days/ })
  await unused.click()
  await expect(rows(page)).toHaveCount(1)
  for (const scale of [150, 200]) {
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size + "%"
    }, scale)
    await filter.click()
    await expect(unused).toBeChecked()
    await unused.scrollIntoViewIfNeeded()
    await expect(page.getByRole("menu")).toBeInViewport({ ratio: 1 })
    await expect(unused.locator("[data-slot=chip-count]")).toBeInViewport({ ratio: 1 })
    await expect(unused.locator("svg")).toBeInViewport({ ratio: 1 })
    await page.keyboard.press("Escape")
    await expect(unused).toBeHidden()
  }
})

test("large text leaves the key, prefix and owner readable below the menu", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 })
  await mockKeys(page)
  await page.goto("/account/keys")
  const key = rows(page).filter({ hasText: "grafana" })
  await expect(key).toBeVisible()
  await risen(page)
  for (const scale of [150, 200]) {
    const large = await page.addStyleTag({ content: `html {font-size:${scale}% !important}` })
    await key.evaluate((card) => card.scrollIntoView({ block: "center" }))
    for (const text of ["grafana", "vpsd_ef56ab12…", "Maria Rusu"]) {
      await expectTextFits(key.getByText(text, { exact: true }))
    }
    await expect(key.getByRole("button", { name: "More actions for grafana" })).toBeInViewport({
      ratio: 1,
    })
    await large.evaluate((style) => {
      style.parentNode?.removeChild(style)
    })
  }
})

test("the keys page stands where it will while the keys are read, and says so when they cannot be", async ({
  page,
}) => {
  await mockKeys(page)
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let fail = true
  await page.route("**/api/v1/tokens/", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await held
    if (fail)
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "internal", message: "the store is locked" } }),
      })
    return route.fallback()
  })
  await page.goto("/account/keys")
  const line = page.locator("[data-slot=host-identity]")
  await expect(line).toContainText("reading")
  await risen(page)
  const waiting = await line.boundingBox()
  const key = line.locator('[data-icon="api-key"]')
  const symbol = await key.boundingBox()
  release()
  // Failed: the line stays, the reason is said, and nothing is offered but another try.
  await expect(page.locator("[data-slot=error-state]")).toContainText(/the store is locked/i)
  await expect(line).toContainText("Unavailable")
  await expect(line).not.toContainText("reading")
  expect(await key.boundingBox()).toEqual(symbol)
  expect((await line.boundingBox())!.y).toBe(waiting!.y)
  await expect(page.getByRole("button", { name: "New key" })).toHaveCount(0)
  fail = false
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(rows(page)).toHaveCount(4)
  await risen(page)
  expect((await line.boundingBox())!.y).toBe(waiting!.y)
  expect(Math.round((await line.boundingBox())!.height)).toBe(Math.round(waiting!.height))
  expect(await key.boundingBox()).toEqual(symbol)
})

test("on a phone the keys line is as tall while the keys are read as once they land", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockKeys(page)
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/tokens/", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await held
    return route.fallback()
  })
  await page.goto("/account/keys")
  const line = page.locator("[data-slot=host-identity]")
  await expect(line).toContainText("reading")
  await risen(page)
  const waiting = (await line.boundingBox())!
  // The loading line holds the command's place with the command itself, held still.
  await expect(line.getByRole("button", { name: "New key" })).toBeDisabled()
  release()
  await expect(rows(page)).toHaveCount(4)
  await risen(page)
  await expect(line.getByRole("button", { name: "New key" })).toBeEnabled()
  const loaded = (await line.boundingBox())!
  expect(loaded.y).toBe(waiting.y)
  expect(Math.round(loaded.height)).toBe(Math.round(waiting.height))
})

test("with no key at all the line says so and the one New key is the empty state's", async ({
  page,
}) => {
  await mockKeys(page, "admin", [])
  await page.goto("/account/keys")
  await expect(page.locator("[data-slot=host-identity]")).toContainText("none in use")
  await expect(page.getByText("No API keys yet")).toBeVisible()
  await expect(page.getByRole("button", { name: "New key" })).toHaveCount(1)
  await page.getByRole("button", { name: "New key" }).click()
  await expect(page.getByRole("dialog")).toBeVisible()
})

test("an API key keeps the owner, prefix and readings visible together", async ({ page }) => {
  await mockKeys(page)
  await page.goto("/account/keys")
  const key = rows(page).filter({ hasText: "grafana" })
  for (const width of [320, 360, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await risen(page)
    await expectTextFits(key.getByText("Maria Rusu", { exact: true }))
    await expectTextFits(key.getByText(/^vpsd_ef56ab12/))
    await expectTextFits(key.getByText(/^used /))
    await expectTextFits(key.getByText(/^until /))
    await expect(key.getByRole("button")).toHaveCount(1)
  }
})

test("double text keeps every key and its own actions in the list, including after filtering", async ({
  page,
}) => {
  await mockKeys(page)
  await page.goto("/account/keys")
  await expect(rows(page)).toHaveCount(4)
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  for (const width of [1280, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    for (const key of keyTokens.filter(
      (token) => !token.revoked && (!token.expiresAt || Date.parse(token.expiresAt) > Date.now()),
    )) {
      const row = rows(page).filter({ hasText: key.name })
      await row.evaluate((el) => el.scrollIntoView({ block: "center" }))
      await expectTextFits(row.getByText(key.name, { exact: true }))
      await expectTextFits(row.getByText(key.userId === 1 ? "You" : "Maria Rusu", { exact: true }))
      const menu = row.getByRole("button", { name: `More actions for ${key.name}` })
      await expectPressBox(menu, 24)
      await menu.focus()
      await page.keyboard.press("Enter")
      await expect(page.getByRole("menuitem", { name: "Revoke key" })).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(menu).toBeFocused()
    }
    const search = page.getByRole("textbox", { name: "Search keys" })
    await search.fill("github-actions")
    await expect(rows(page)).toHaveCount(1)
    await expectTextFits(rows(page).getByText(/^expires in /))
    await expectTextFits(rows(page).getByText("You", { exact: true }))
    await search.clear()
  }
})

test.describe("a replacement on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("Back keeps the only copy and an explicit Close never revokes the old key", async ({
    page,
  }) => {
    const { calls } = await mockKeys(page)
    await page.goto("/account/keys")
    // Give the app router ownership of this entry before simulating navigation.
    await expect(rows(page)).toHaveCount(4)
    await page.evaluate(() => window.history.pushState(null, "", "/account/keys#keys"))
    await expect(page).toHaveURL(/\/account\/keys#keys$/)
    await action(page, "github-actions", "Replace key")
    await page.getByRole("button", { name: "Create replacement" }).tap()
    const result = page.getByRole("dialog", { name: "Your new key" })
    const key = "vpsd_synthetic_key_101"
    const value = result.getByText(key, { exact: true })
    await expect(value).toBeVisible()
    await page.evaluate(() => window.history.back())
    const footer = result.locator("[data-overlay-footer]")
    const back = footer.getByRole("button", { name: "Go back" })
    await expect(back).toBeFocused()
    await expect(page).toHaveURL(/\/account\/keys#keys$/)
    await expect(value).toBeVisible()
    await expect(result.getByRole("button", { name: "Copy key" })).toBeEnabled()
    await expect(result.getByRole("button", { name: "Copy command" })).toBeEnabled()
    await expectPressBox(back)
    await page.setViewportSize({ width: 844, height: 390 })
    await expectPressBox(back)
    await back.tap()
    await expect(value).toBeVisible()
    await expect(result.getByRole("button", { name: "Revoke previous key" })).toBeVisible()
    await page.setViewportSize({ width: 320, height: 780 })
    await result.locator("[data-slot=dialog-close]").tap()
    await expect(back).toBeFocused()
    const close = footer.getByRole("button", { name: "Close", exact: true })
    await expectPressBox(close)
    await close.tap()
    await expect(result).toHaveCount(0)
    const original = rows(page).filter({ hasText: keyTokens[0].prefix })
    await expect(
      original.getByRole("button", { name: "More actions for github-actions" }),
    ).toBeFocused()
    await expect(page.locator("body")).not.toContainText(key)
    expect(calls.map((call) => call.method)).toEqual(["POST"])
    expect(
      await page.evaluate(
        (key) =>
          JSON.stringify([location.href, history.state, sessionStorage, localStorage]).includes(
            key,
          ),
        key,
      ),
    ).toBe(false)
  })
})
