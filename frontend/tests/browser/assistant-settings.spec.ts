import { expectSettingsColumn } from "./detail-frame"
import { expect, test, type Page } from "@playwright/test"
import { json, mockHost, user } from "./host-fixture"
import { risen } from "./risen"

/**
 * The assistant's settings view (`/assistant?view=settings`): one centred
 * column of sections on hairlines, as a project's settings are. The chat in
 * front of it, and what the settings write, are `assistant.spec.ts`'s.
 */

const PRESETS = [
  ["anthropic", "Anthropic", "Claude, with your API key", "claude"],
  ["openai", "OpenAI", "GPT models, with your API key", "openai"],
  ["openrouter", "OpenRouter", "Hundreds of models behind one key", "openrouter"],
  ["gemini", "Google Gemini", "Gemini, with an AI Studio key", "gemini"],
  ["ollama", "Ollama", "A model running on this machine", "ollama"],
].map(([id, label, detail, product]) => ({
  id,
  label,
  detail,
  product,
  provider: id === "anthropic" ? "anthropic" : "openai",
  keyRequired: id !== "ollama",
}))

const configured = {
  configured: true,
  provider: "anthropic",
  preset: "anthropic",
  tools: true,
  model: "claude-opus-5-5",
  modelLabel: "Claude Opus 5.5",
  keySet: true,
  models: [{ id: "claude-opus-5-5", label: "Claude Opus 5.5" }],
  presets: PRESETS,
  defaultMode: "changes",
  updatedAt: "2026-10-30T09:00:00Z",
  updatedBy: "operator",
  profiles: [
    {
      preset: "anthropic",
      provider: "anthropic",
      model: "claude-opus-5-5",
      modelLabel: "Claude Opus 5.5",
      keySet: true,
      active: true,
    },
    {
      preset: "openrouter",
      provider: "openai",
      model: "deepseek/deepseek-r2",
      keySet: true,
      active: false,
    },
  ],
}

const projects = [7, 8, 9].map((id) => ({ id, name: `project-${id}`, status: "ready" }))

async function mockSettings(page: Page, settings: object = configured) {
  await mockHost(page)
  await page.route("**/api/v1/assistant", (route) => json(route, settings))
  await page.route("**/api/v1/deploy/?log=false", (route) => json(route, projects))
}

const sections = (page: Page) => page.locator("[data-slot=setting]")

for (const width of [1440, 1280, 390]) {
  test(`the settings are one column of sections, with no frame round any, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockSettings(page)
    await page.goto("/assistant?view=settings")
    await expect(sections(page).locator("h2")).toHaveText([
      "Model",
      "Providers",
      "Default mode",
      "Where it works",
      "Ask about a deployment",
    ])
    // One column, every section on the same two edges, and no framed panel.
    await risen(page)
    const boxes = await sections(page).evaluateAll((all) =>
      all.map((section) => {
        const box = section.getBoundingClientRect()
        return { x: Math.round(box.x), width: Math.round(box.width) }
      }),
    )
    expect(new Set(boxes.map((box) => `${box.x}:${box.width}`)).size).toBe(1)
    expect(boxes[0].width).toBeLessThanOrEqual(768)
    await expect(page.locator("[data-slot=page] [data-slot=panel]")).toHaveCount(0)
    await expect(page.locator("[data-slot=page] [data-slot=stat-grid]")).toHaveCount(0)

    // Model: who answers as a line of facts, and the picker at its end.
    const model = page.locator("#assistant-model")
    const switcher = (await page.locator("[data-slot=page-view-controls]").boundingBox())!
    const panel = page.locator("[data-slot=page-view-panel]")
    await expectSettingsColumn(model, panel)
    const body = (await panel.boundingBox())!
    if (width === 1440) {
      expect(Math.round(body.y - switcher.y)).toBe(0)
      expect(Math.round(body.x - switcher.x - switcher.width)).toBe(24)
    } else {
      expect(Math.round(body.y - switcher.y - switcher.height)).toBe(16)
      expect(body.x).toBe(switcher.x)
    }
    await expect(model.locator('img[src="/logos/claude.svg"]').first()).toBeVisible()
    await expect(model).toContainText("Anthropic")
    await expect(model).toContainText("claude-opus-5-5")
    await expect(model).toContainText("set up by operator on Oct 30, 2026")
    await expect(model.locator("[data-slot=model-picker]")).toContainText("Claude Opus 5.5")

    // Providers: a grid of cards of one height, the one in use first.
    const providers = page.getByRole("list", { name: "Providers" }).getByRole("listitem")
    await expect(providers).toHaveCount(5)
    await expect(providers.first()).toContainText("Anthropic")
    await expect(providers.first()).toContainText("In use")
    await expect(providers.nth(1)).toContainText("deepseek/deepseek-r2")
    const heights = await providers.evaluateAll((all) =>
      all.map((card) => card.getBoundingClientRect().height),
    )
    expect(new Set(heights).size).toBe(1)

    // Default mode: three cards, the chosen one lit, and one clause over them.
    const modes = page.getByRole("group", { name: "Default mode" })
    await expect(modes.locator("[data-slot=choice-card]")).toHaveCount(3)
    await expect(modes.locator("[data-selected]")).toContainText("Ask before changes")
    // Only the chosen mode has a mark after its name, the selection tick.
    await expect(modes.locator("[data-selected] button + svg")).toHaveCount(1)
    await expect(
      modes.locator("[data-slot=choice-card]:not([data-selected]) button + svg"),
    ).toHaveCount(0)
    await expect(page.getByText("Conversations start on Ask before changes")).toBeVisible()
    // The paragraph that stood under them is behind the head's mark.
    await expect(page.getByText(/stay out of its reach/)).toHaveCount(0)
    await page.getByRole("button", { name: "What holds in every mode" }).hover()
    await expect(page.getByRole("tooltip")).toContainText("every call it makes is audited")

    // One leading mark and one named link per destination, with no trailing arrow.
    const destinations = page.getByRole("list", { name: "Where it works" })
    const places = destinations.getByRole("listitem")
    await expect(destinations.getByRole("link")).toHaveCount(8)
    for (const [name, href] of [
      ["The whole server", "/assistant"],
      ["Ask from any page", "/assistant"],
      ["Projects", "/deploy"],
      ["New project", "/deploy/new"],
      ["Databases", "/databases"],
      ["SQL editor", "/databases"],
      ["Commands on the host", "/terminal"],
      ["Excalidraw", "/excalidraw"],
    ]) {
      const link = destinations.getByRole("link", { name, exact: true })
      await expect(link).toHaveAttribute("href", href)
      await expect(
        places.filter({ has: page.getByRole("link", { name, exact: true }) }).locator("svg"),
      ).toHaveCount(1)
    }
    const placeHeights = await places.evaluateAll((all) =>
      all.map((row) => row.getBoundingClientRect().height),
    )
    // In a phone's group a sentence longer than the row takes a second line rather than a cut.
    expect(new Set(placeHeights)).toEqual(new Set(width === 390 ? [58, 74] : [58]))
    const clipped = await places.evaluateAll((items) =>
      items
        .filter((item) =>
          [...item.querySelectorAll("span")].some(
            (span) => span.clientWidth && span.scrollWidth > span.clientWidth + 1,
          ),
        )
        .map((item) => item.textContent),
    )
    expect(clipped).toEqual([])
    // Asking about a page is the palette's since Search stands alone in the
    // rail (0.9.1): the row names where it is, not a button that is gone.
    await expect(places.filter({ hasText: "Ask from any page" })).toContainText(
      "In Search, Ask the assistant about this page",
    )
    await expect(places.filter({ hasText: "beside Search" })).toHaveCount(0)

    await expect(
      page
        .getByRole("list", { name: "Deployments to ask about" })
        .getByRole("link", { name: "Ask about project-7" }),
    ).toHaveAttribute("href", "/deploy/7/assistant")
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false)
  })
}

test("a mode is written once however fast it is pressed", async ({ page }) => {
  await mockSettings(page)
  const written: unknown[] = []
  let answer = () => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route("**/api/v1/assistant/preferences", async (route) => {
    written.push(route.request().postDataJSON())
    await held
    await json(route, { ...configured, defaultMode: "full" })
  })
  await page.goto("/assistant?view=settings")
  const modes = page.getByRole("group", { name: "Default mode" })
  await modes.getByRole("button", { name: /^Full access/ }).click()
  // While the first write is out the other cards carry no control.
  await expect(modes.getByRole("button", { name: /^Ask every time/ })).toHaveCount(0)
  await modes.locator("[data-slot=choice-card]", { hasText: "Ask every time" }).click()
  answer()
  await expect(modes.getByRole("button", { name: /^Ask every time/ })).toBeVisible()
  expect(written).toEqual([{ defaultMode: "full" }])
})

test("an account that may not change the settings reads them, with nothing to press", async ({
  page,
}) => {
  await mockSettings(page)
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/assistant?view=settings")
  const modes = page.getByRole("group", { name: "Default mode" })
  await expect(modes.locator("[data-selected]")).toContainText("Ask before changes")
  await expect(modes.getByRole("button")).toHaveCount(0)
  const providers = page.getByRole("list", { name: "Providers" })
  await expect(providers.getByRole("listitem").first()).toContainText("In use")
  await expect(providers.getByRole("button")).toHaveCount(0)
  // What is saved says so; what is not offers nothing to an account that
  // could not take it.
  await expect(providers.getByText("Saved", { exact: true })).toHaveCount(1)
  await expect(providers.getByText("Set up", { exact: true })).toHaveCount(0)
})

test("enlarged text keeps the provider and model readable on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 770 })
  await mockSettings(page, { configured: false, models: [], presets: PRESETS, profiles: [] })
  await page.goto("/assistant?view=settings")
  await page.addStyleTag({ content: "html{font-size:200% !important}" })
  const setup = page.getByRole("button", { name: "Set up the assistant", exact: true })
  const provider = page.getByRole("button", { name: "Anthropic: set up", exact: true })
  for (const value of [
    setup,
    provider.getByText("Anthropic", { exact: true }),
    provider.getByText(PRESETS[0].detail, { exact: true }),
  ]) {
    await expect(value).toBeVisible()
    expect(
      await value.evaluate(
        (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1,
      ),
    ).toBe(true)
  }
  await provider.click()
  await expect(page.getByRole("dialog")).toBeVisible()
})

test("off, the page's name line says so and its one command sets it up", async ({ page }) => {
  await mockSettings(page, { configured: false, models: [], presets: PRESETS, profiles: [] })
  await page.goto("/assistant?view=settings")
  const line = page.getByRole("region", { name: "About the assistant" })
  await expect(line.getByText("Assistant", { exact: true })).toBeVisible()
  await expect(line.getByText("off", { exact: true })).toBeVisible()
  // The line says all that the Model section had to say.
  await expect(sections(page).locator("h2")).toHaveText([
    "Providers",
    "Default mode",
    "Where it works",
  ])
  await expect(page.getByText("5 to choose from")).toBeVisible()
  const providers = page.getByRole("list", { name: "Providers" })
  await expect(providers.getByText("Set up", { exact: true })).toHaveCount(0)
  await expect(providers.getByRole("button")).toHaveCount(PRESETS.length)
  await expect(page.getByText(/even what outlasts the chat/)).toBeVisible()
  await line.getByRole("button", { name: "Set up the assistant" }).click()
  await expect(page.getByRole("dialog", { name: "Set up the assistant" })).toBeVisible()
})

test("off on a phone, the head has the name and the model section the command", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockSettings(page, { configured: false, models: [], presets: PRESETS, profiles: [] })
  await page.goto("/assistant?view=settings")
  await expect(page.locator("[data-slot=phone-head]")).toContainText("Assistant")
  await expect(page.getByRole("region", { name: "About the assistant" })).toHaveCount(0)
  const model = page.locator("#assistant-model")
  await expect(model.getByText("The assistant is off", { exact: true })).toBeVisible()
  await model.getByRole("button", { name: "Set up the assistant" }).click()
  await expect(page.getByRole("dialog", { name: "Set up the assistant" })).toBeVisible()
})
