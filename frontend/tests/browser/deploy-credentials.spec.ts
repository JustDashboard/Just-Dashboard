import { expect, test, type Page } from "@playwright/test"
import { json, mockProject, now } from "./deploy-fixture"
import { expectPhoneScreen } from "./phone-screen"
import { expectPressBox, expectPressBoxes } from "./press-box"
import { risen } from "./risen"
import { expectTextFits } from "./text-fit"

/**
 * The fleet-level Credentials page (`/deploy/credentials`): a page of its
 * own rather than a project tab, since one token or key is shared by every
 * project that references it. The showcase fixture supplies an installed
 * GitHub App. The other cases supply the credentials each test needs.
 */

/** One credential's card. The list groups them under In use / Not in use, so a card is found by its slot. */
function credentialRow(page: Page, name: string) {
  return page
    .getByRole("list", { name: "Credentials" })
    .locator("[data-slot=choice-row]", { hasText: name })
}

const githubToken = {
  id: 5,
  name: "github-pat",
  kind: "git_bearer",
  target: "github.com",
  createdAt: now,
  updatedAt: now,
  lastUsedAt: undefined,
  usedBy: 0,
}

const registryLogin = {
  id: 9,
  name: "registry-login",
  kind: "registry",
  target: "ghcr.io",
  username: "deploy",
  createdAt: now,
  updatedAt: "2026-09-03T09:00:00Z",
  lastUsedAt: "2026-09-03T09:00:00Z",
  usedBy: 2,
}

const providerToken = {
  id: 11,
  name: "github-api",
  kind: "provider_token",
  target: "",
  createdAt: now,
  updatedAt: now,
  lastUsedAt: undefined,
  usedBy: 0,
}

test("lists credentials as one-line cards drawn as their hosts, with no tiles over them", async ({
  page,
}) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/credentials", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    // The fleet holds the first of the two projects, so one is drawn by name.
    await json(route, [githubToken, { ...registryLogin, usedByProjectIds: [7, 8] }])
  })
  await page.route("**/api/v1/deploy/github-app/", (route) =>
    json(route, { configured: false, installations: [] }),
  )

  await page.goto("/deploy/credentials")
  await expect(page.getByRole("heading", { name: "Credentials", exact: true })).toBeVisible()

  // The page has no tiles: how many are held and across how many hosts is the
  // list's header's, and the rest is on the cards.
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(
    page.locator("[data-slot=panel-header]").filter({ hasText: "Saved credentials" }),
  ).toContainText("2 credentials · 2 hosts")
  // The App's state is said by its own section.
  await expect(
    page
      .locator("[data-slot=panel-header]")
      .filter({ hasText: "GitHub App" })
      .getByText("Not connected", { exact: true }),
  ).toBeVisible()
  await expect(page.getByRole("list", { name: "GitHub App setup" })).toBeVisible()
  // What the App would carry is said in words, with no picture of it.
  await expect(
    page.getByText("push, pull request and clone in · commit status and preview comment out"),
  ).toBeVisible()

  // Used first, under a rule saying so.
  await expect(page.getByText("In use", { exact: true }).last()).toBeVisible()
  await expect(page.getByText("Not in use", { exact: true })).toBeVisible()

  const github = credentialRow(page, "github-pat")
  await expect(github.getByText("Git token", { exact: true })).toBeVisible()
  await expect(github.getByText("github.com")).toBeVisible()
  await expect(github.getByText("not in use")).toBeVisible()
  // Amber: a credential nobody uses is one nobody would notice being used.
  await expect(github.locator(".text-warning")).toHaveText("never used")
  // Drawn as the host it signs in to.
  await expect(github.locator('img[src="/logos/github.svg"]')).toHaveCount(1)
  await expect(github.getByRole("button", { name: "Edit github-pat" })).toBeVisible()

  const registry = credentialRow(page, "registry-login")
  await expect(registry.getByText("Registry", { exact: true })).toBeVisible()
  await expect(registry.getByText("ghcr.io · deploy")).toBeVisible()
  await expect(registry.getByText("used by 2 projects")).toBeVisible()
  await expect(registry.getByText(/last used/)).toBeVisible()
  await expect(registry.locator(".text-warning")).toHaveCount(0)
  // The project reading through it is named on the card's own line, so the
  // verbs stand on the card's middle rather than level with the name over an
  // empty corner.
  await expect(registry.getByText("api-production", { exact: true })).toBeVisible()
  const card = (await registry.boundingBox())!
  const verb = (await registry.getByRole("button", { name: "Test", exact: true }).boundingBox())!
  expect(Math.abs(card.y + card.height / 2 - (verb.y + verb.height / 2))).toBeLessThanOrEqual(1)

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.screenshot({ path: test.info().outputPath("credentials-1280.png"), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)
  // On a phone the kind moves under the name rather than off the card.
  await expect(registry.getByText("Registry", { exact: true })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath("credentials-390.png"), fullPage: true })
})

for (const touch of [true, false]) {
  test.describe(`projects on a credential with ${touch ? "touch" : "mouse"}`, () => {
    test.use({ hasTouch: touch, viewport: { width: 1366, height: 1024 } })

    test("the first three links and the overflow menu have separate targets", async ({ page }) => {
      await mockProject(page, { showcase: true })
      await page.route("**/api/v1/deploy/credentials", (route) =>
        json(route, [{ ...registryLogin, usedBy: 4, usedByProjectIds: [7, 8, 10, 11] }]),
      )
      await page.goto("/deploy/credentials")
      const card = credentialRow(page, "registry-login")
      const links = card.getByRole("link")
      const more = card.getByRole("button", { name: "More projects using registry-login" })
      await expect(links).toHaveCount(3)
      const size = touch ? 44 : 24
      await expectPressBoxes(links, size)
      await expectPressBox(more, size)
      await page.setViewportSize({ width: 320, height: 640 })
      await expect(card.getByText("Registry", { exact: true })).toBeVisible()
      await expectPressBoxes(links, size)
      await expectPressBox(more, size)
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      if (touch) await more.tap()
      else await more.click()
      const menu = page.getByRole("menu")
      await expectPhoneScreen(menu, "destinations", 320, 640)
      const project = menu.getByRole("menuitem", { name: "shop-stack" })
      await expect(project).toHaveAttribute("href", "/deploy/11")
      await expectPressBox(project)
    })
  })
}

test("at 320px a name that would be cut sends the row's commands below it", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 770 })
  await mockProject(page, { showcase: true })
  await page.goto("/deploy/credentials")
  await expect(page.getByRole("list", { name: "Credentials" })).toBeVisible()
  await risen(page)
  for (const [name, beside] of [
    ["acme (GitHub App)", false],
    ["GitLab deploy token", false],
    ["Codeberg deploy key", false],
    // Two short words leave room for the commands, so this row keeps one line.
    ["Docker Hub", true],
  ] as const) {
    const row = credentialRow(page, name)
    const title = row.getByText(name, { exact: true })
    await expectTextFits(title, { scroll: true })
    const words = (await title.boundingBox())!
    const test = (await row.getByRole("button", { name: "Test", exact: true }).boundingBox())!
    if (beside) expect(test.y, name).toBeLessThan(words.y + words.height)
    else expect(test.y, name).toBeGreaterThanOrEqual(words.y + words.height)
  }
})

test("at 200% text the GitHub App name and repository scope stay readable", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 770 })
  await mockProject(page, { showcase: true })
  await page.goto("/deploy/credentials")
  const accounts = page.getByRole("list", { name: "GitHub App installations" })
  await expect(accounts).toBeVisible()
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  await page.evaluate(() => document.fonts.ready)
  for (const value of [
    page.getByText("Just Dashboard (acme)", { exact: true }),
    accounts.getByText("organization · selected repositories", { exact: true }),
  ]) {
    await expect(value).toBeVisible()
    expect(await value.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), String(value)).toBe(
      true,
    )
  }
})

test("the GitHub App link waits for the account actions before placing the phone screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProject(page, { showcase: true })
  const app = Promise.withResolvers<void>()
  await page.route("**/api/v1/deploy/github-app/", async (route) => {
    await app.promise
    await route.fallback()
  })
  const panel = page.locator("#github-app")
  const heading = panel.getByRole("heading", { name: "GitHub App", exact: true })
  try {
    await page.goto("/deploy/credentials#github-app")
    await expect(heading).toBeVisible()
    await expect(heading).not.toBeFocused()
  } finally {
    app.resolve()
  }
  await expect(heading).toBeFocused()
  await expect(panel.getByRole("link", { name: "Import a repository" })).toBeInViewport({
    ratio: 1,
  })
  await expect(panel).toBeInViewport({ ratio: 1 })
})

test("an installed GitHub App keeps its scope and projects without setup on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProject(page)
  await page.route("**/api/v1/deploy/credentials", (route) =>
    json(route, [
      githubToken,
      {
        ...registryLogin,
        name: "github-app",
        kind: "github_app",
        target: "github.com",
        usedBy: 1,
        usedByProjectIds: [7],
      },
    ]),
  )
  const webhookUrl = "https://dashboard.example.test/api/v1/deploy/github-app/webhook"
  await page.route("**/api/v1/deploy/github-app/", (route) =>
    json(route, {
      configured: true,
      webhookUrl,
      installUrl: "https://github.com/apps/test/installations/new",
      installations: [
        {
          id: 1,
          account: "operator",
          accountType: "User",
          repositorySelection: "selected",
          credentialId: registryLogin.id,
          htmlUrl: "https://github.com/settings/installations/1",
        },
      ],
    }),
  )
  await page.goto("/deploy/credentials")
  await expect(credentialRow(page, "github-pat").getByText("never used")).toBeInViewport()
  const accounts = page.getByRole("list", { name: "GitHub App installations" })
  await expect(accounts).toContainText("selected repositories")
  await expect(accounts).toContainText("1 project")
  await expect(page.getByRole("list", { name: "GitHub App setup" })).toHaveCount(0)
  await expect(page.getByText(webhookUrl, { exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Import a repository" })).toHaveAttribute(
    "href",
    "/deploy/new",
  )
  const project = credentialRow(page, "github-app").getByRole("link", { name: "api-production" })
  await expect(project).toHaveAttribute("href", "/deploy/7")
  await project.click()
  await expect(page).toHaveURL(/\/deploy\/7$/)
})

test("a provider token that writes commit statuses is in use, and can still be removed", async ({
  page,
}) => {
  await mockProject(page)
  const gitlabApi = {
    ...providerToken,
    name: "gitlab-api",
    target: "gitlab.example.test",
    lastUsedAt: now,
    reportsForProjectIds: [7],
  }
  await page.route("**/api/v1/deploy/credentials", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await json(route, [githubToken, gitlabApi])
  })
  await page.route("**/api/v1/deploy/github-app/", (route) =>
    json(route, { configured: false, installations: [] }),
  )
  await page.goto("/deploy/credentials")

  // Nothing deploys through it, but a project's statuses go out with it, so
  // it is not filed with the tokens nobody uses.
  const card = credentialRow(page, "gitlab-api")
  await expect(card.getByText("writes statuses for 1 project")).toBeVisible()
  await expect(card.getByText("api-production", { exact: true })).toBeVisible()
  const inUse = page.getByText("In use", { exact: true }).last()
  const idle = page.getByText("Not in use", { exact: true })
  expect((await inUse.boundingBox())!.y).toBeLessThan((await card.boundingBox())!.y)
  expect((await card.boundingBox())!.y).toBeLessThan((await idle.boundingBox())!.y)

  // Removing it says what stops, and that nothing about deploying does.
  await card.getByRole("button", { name: "Actions for gitlab-api" }).click()
  await page.getByRole("menuitem", { name: "Remove credential" }).click()
  await expect(
    page.getByText(
      "It writes commit statuses for 1 project. They stop until another token for gitlab.example.test is saved; how they deploy does not change.",
    ),
  ).toBeVisible()
  await expect(page.getByText(/refuses to remove it/)).toHaveCount(0)
})

test("an empty list offers the four kinds, each opening its own form", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/credentials", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await json(route, [])
  })

  await page.goto("/deploy/credentials")
  await page.getByRole("button", { name: "Add SSH key" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("button", { name: /^SSH key/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.locator("textarea#credential-secret")).toHaveCount(1)
})

test("the SSH key secret is a PEM textarea; every other kind is a password input", async ({
  page,
}) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/credentials", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await json(route, [])
  })

  await page.goto("/deploy/credentials")
  await page.getByRole("button", { name: "Add credential" }).click()

  // Git token over HTTPS is the default selection: a password field that
  // reads the token it is given, and can show it.
  await expect(page.locator("input#credential-secret")).toHaveCount(1)
  await expect(page.locator("textarea#credential-secret")).toHaveCount(0)
  await expect(page.locator("input#credential-secret")).toHaveAttribute("type", "password")
  await page.getByRole("button", { name: "Show token" }).click()
  await expect(page.locator("input#credential-secret")).toHaveAttribute("type", "text")
  await page.locator("#credential-target").fill("github.com")
  await page.locator("#credential-secret").fill("glpat-abcdefghij")
  await expect(page.getByRole("dialog").getByText("GitLab token", { exact: true })).toBeVisible()
  await expect(
    page.getByText("This looks like a GitLab token, but the host is github.com."),
  ).toBeVisible()

  // Kind is a set of choice cards: each carries its own sentence in its
  // accessible name, so the match is a prefix.
  await page.getByRole("button", { name: /^SSH key/ }).click()
  await expect(page.locator("textarea#credential-secret")).toHaveCount(1)
  await expect(page.locator("input#credential-secret")).toHaveCount(0)
  await expect(
    page.getByText(
      "A private key in PEM form; the public half goes in the provider's deploy keys.",
    ),
  ).toBeVisible()
  // The key names its format on its first line, and the public half is caught.
  await page.locator("#credential-secret").fill("-----BEGIN OPENSSH PRIVATE KEY-----\nabc")
  await expect(page.getByText("OpenSSH private key", { exact: true })).toBeVisible()
  await page.locator("#credential-secret").fill("ssh-ed25519 AAAAC3Nza ops@laptop")
  await expect(page.getByText(/That is the public half/)).toBeVisible()

  await page.getByRole("button", { name: /^Registry login/ }).click()
  await expect(page.getByLabel("Username", { exact: true })).toBeVisible()
  await expect(page.locator("input#credential-secret")).toHaveCount(1)
})

test("a pasted URL or SSH remote is saved as a bare host", async ({ page }) => {
  await mockProject(page)
  const posts: Record<string, unknown>[] = []
  await page.route("**/api/v1/deploy/credentials", async (route) => {
    if (route.request().method() === "POST") {
      posts.push(route.request().postDataJSON() as Record<string, unknown>)
      return json(route, { ...githubToken, id: 6, name: "Pasted" })
    }
    await json(route, [])
  })

  await page.goto("/deploy/credentials")
  await page.getByRole("button", { name: "Add credential" }).click()
  const dialog = page.getByRole("dialog")
  const submit = dialog.getByRole("button", { name: "Add credential" })
  // Nothing to seal yet: the button waits rather than bouncing off a 400.
  await expect(submit).toBeDisabled()
  await page.locator("#credential-name").fill("Pasted")
  await page.locator("#credential-target").fill("https://github.com/acme/app.git")
  // What it will be saved as is said before the press.
  await expect(dialog.getByText("saves as github.com")).toBeVisible()
  await page.locator("#credential-secret").fill("ghp_token")
  await submit.click()
  await expect(page.getByText("Credential added")).toBeVisible()
  expect(posts.at(-1)?.target).toBe("github.com")

  await page.getByRole("button", { name: "Add credential" }).click()
  await page.getByRole("button", { name: /^SSH key/ }).click()
  await page.locator("#credential-name").fill("Pasted")
  await page.locator("#credential-target").fill("git@gitlab.com:acme/app.git")
  await page.locator("#credential-secret").fill("-----BEGIN OPENSSH PRIVATE KEY-----")
  await submit.click()
  await expect.poll(() => posts.length).toBe(2)
  expect(posts.at(-1)?.target).toBe("gitlab.com")
})

test("a shape refusal from the server is shown under the form, not as a toast", async ({
  page,
}) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/credentials", async (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "invalid_credential",
            message:
              "invalid deployment credential: bearer token is empty, too long or contains unsupported characters",
          },
        }),
      })
    }
    await json(route, [])
  })

  await page.goto("/deploy/credentials")
  await page.getByRole("button", { name: "Add credential" }).click()
  const dialog = page.getByRole("dialog")
  await page.locator("#credential-name").fill("Bad")
  await page.locator("#credential-secret").fill("has spaces")
  await dialog.getByRole("button", { name: "Add credential" }).click()
  await expect(dialog.getByRole("alert")).toContainText("unsupported characters")
  // The panel stays open with what was typed, so the token can be corrected.
  await expect(page.locator("#credential-name")).toHaveValue("Bad")
})

test("editing without retyping the secret omits it from the save", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/credentials", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await json(route, [githubToken])
  })
  const puts: Record<string, unknown>[] = []
  await page.route("**/api/v1/deploy/credentials/5", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    puts.push(route.request().postDataJSON() as Record<string, unknown>)
    await json(route, { ...githubToken, name: "github-pat-renamed" })
  })

  await page.goto("/deploy/credentials")
  await credentialRow(page, "github-pat")
    .getByRole("button", { name: "Actions for github-pat" })
    .click()
  await page.getByRole("menuitem", { name: "Edit credential" }).click()

  // The kind is fixed once created: the sheet opens on the credential
  // itself, its kind a fact rather than a picker.
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("button", { name: /^SSH key/ })).toHaveCount(0)
  await expect(dialog.getByText("Git token", { exact: true })).toBeVisible()
  await expect(page.getByText("Leave empty to keep the stored secret.")).toBeVisible()
  // The server's rule for a name is lit and waited on: a space is refused.
  await page.getByLabel("Name", { exact: true }).fill("github pat")
  await expect(page.getByRole("button", { name: "Save credential" })).toBeDisabled()
  await page.getByLabel("Name", { exact: true }).fill("github-pat-renamed")
  await page.getByRole("button", { name: "Save credential" }).click()
  await expect(page.getByText("Credential saved")).toBeVisible()

  expect(puts.at(-1)?.secret).toBeUndefined()
  expect(puts.at(-1)?.name).toBe("github-pat-renamed")
})

test("Test asks every kind for something to try and shows the result inline", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/credentials", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await json(route, [githubToken, registryLogin, providerToken])
  })
  const probes: Record<string, unknown>[] = []
  await page.route("**/api/v1/deploy/credentials/*/test", async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    probes.push(route.request().postDataJSON() as Record<string, unknown>)
    await json(route, { ok: true, message: "Connected as deploy-bot" })
  })

  await page.goto("/deploy/credentials")
  await credentialRow(page, "github-pat").getByRole("button", { name: "Test" }).click()
  // Scoped to the dialog: its own footer button shares the row icon's name.
  const dialog = page.getByRole("dialog", { name: "Test github-pat" })
  await expect(dialog).toBeVisible()
  const run = dialog.getByRole("button", { name: "Test", exact: true })
  // The server refuses a probe with nothing to read, so the button waits.
  await expect(run).toBeDisabled()
  await expect(dialog.getByText("owner/name on github.com, or a full Git URL.")).toBeVisible()
  await dialog.locator("#credential-test-subject").fill("acme/app")
  await run.click()
  await expect(dialog.getByText("Connected as deploy-bot")).toBeVisible()
  expect(probes.at(-1)?.repository).toBe("acme/app")
  await dialog.getByRole("button", { name: "Close" }).first().click()

  // A registry login is tried against an image on its own host — the
  // dialog used to send nothing at all for this kind, which the server
  // always refused.
  await credentialRow(page, "registry-login").getByRole("button", { name: "Test" }).click()
  const registry = page.getByRole("dialog", { name: "Test registry-login" })
  await expect(registry.getByLabel("Image")).toBeVisible()
  await expect(registry.getByText("An image on ghcr.io to resolve with this login.")).toBeVisible()
  await registry.locator("#credential-test-subject").fill("ghcr.io/acme/app:latest")
  await registry.getByRole("button", { name: "Test", exact: true }).click()
  await expect(registry.getByText("Connected as deploy-bot")).toBeVisible()
  expect(probes.at(-1)?.repository).toBe("ghcr.io/acme/app:latest")
  await registry.getByRole("button", { name: "Close" }).first().click()

  // A provider token without a saved host needs the whole URL.
  await credentialRow(page, "github-api").getByRole("button", { name: "Test" }).click()
  const provider = page.getByRole("dialog", { name: "Test github-api" })
  await expect(
    provider.getByText("A full Git URL — this credential has no saved host."),
  ).toBeVisible()
})

test("Test shows a probe the server refused as a field error", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/credentials", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await json(route, [githubToken])
  })
  await page.route("**/api/v1/deploy/credentials/5/test", async (route) => {
    await route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "invalid_credential",
          message:
            "invalid deployment credential: repository must be a Git URL or an owner/name path",
        },
      }),
    })
  })

  await page.goto("/deploy/credentials")
  await credentialRow(page, "github-pat").getByRole("button", { name: "Test" }).click()
  const dialog = page.getByRole("dialog", { name: "Test github-pat" })
  await dialog.locator("#credential-test-subject").fill("bad path")
  await dialog.getByRole("button", { name: "Test", exact: true }).click()
  await expect(dialog.getByRole("alert")).toContainText("owner/name path")
})

for (const width of [390, 1440]) {
  test.describe(`Credential authorization at ${width}px`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, hasTouch: width === 390 })

    test("GitHub's redirect is finished from the page with the code and state it carried", async ({
      page,
    }) => {
      await mockProject(page)
      await page.route("**/api/v1/deploy/credentials", async (route) => {
        if (route.request().method() !== "GET") return route.fallback()
        await json(route, [])
      })
      const exchanges: Record<string, unknown>[] = []
      await page.route("**/api/v1/deploy/github-app/callback", async (route) => {
        exchanges.push(route.request().postDataJSON() as Record<string, unknown>)
        await json(route, { slug: "just-dashboard-ab12", owner: "acme" })
      })

      // GitHub lands the browser here without the session cookie (a cross-site
      // navigation), so the page itself has to post the exchange.
      await page.goto("/deploy/credentials?code=one-time-code&state=issued-state")
      await expect(page.getByText("just-dashboard-ab12 is connected.")).toBeVisible()
      expect(exchanges).toEqual([{ code: "one-time-code", state: "issued-state" }])
      // Both came off the address, so a reload cannot replay the exchange.
      expect(new URL(page.url()).search).toBe("")
      await page.reload()
      await expect(page.getByRole("heading", { name: "Credentials", exact: true })).toBeVisible()
      expect(exchanges).toHaveLength(1)
    })
  })
}

test("removing a credential still in use shows the server's reason once", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/credentials", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await json(route, [registryLogin])
  })
  await page.route("**/api/v1/deploy/credentials/9", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "credential_in_use", message: "Used by 2 projects' current source." },
      }),
    })
  })

  await page.goto("/deploy/credentials")
  await credentialRow(page, "registry-login")
    .getByRole("button", { name: "Actions for registry-login" })
    .click()
  await page.getByRole("menuitem", { name: "Remove credential" }).click()
  // The confirmation says what the server will answer before it is asked.
  await expect(page.getByText(/refuses to remove it while their sources point at it/)).toBeVisible()
  await page.getByRole("button", { name: "Remove credential" }).click()

  // No special-cased toast for this refusal: the confirm dialog's own
  // failure toast already names the server's message, which for
  // `credential_in_use` names the projects, so it is shown exactly once.
  await expect(page.getByText("Remove registry-login failed")).toBeVisible()
  await expect(page.getByText("Used by 2 projects' current source.")).toHaveCount(1)
})

test("a role without system.admin is not shown the list it may not read", async ({ page }) => {
  await mockProject(page)
  // The list is an administrator's read: the server answers anyone else 403.
  const reads: string[] = []
  await page.route("**/api/v1/deploy/credentials", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    reads.push(route.request().url())
    await route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "forbidden", message: "forbidden" } }),
    })
  })
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, {
      authenticated: true,
      needsTotp: false,
      needsEnrollment: false,
      require2fa: false,
      capabilities: ["read"],
    }),
  )

  await page.goto("/deploy/credentials")
  await expect(page.getByText("An administrator manages the saved credentials.")).toBeVisible()
  // Asked for nothing it would be refused, and drawn no readings of it.
  expect(reads).toEqual([])
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Add credential" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Test" })).toHaveCount(0)
})
