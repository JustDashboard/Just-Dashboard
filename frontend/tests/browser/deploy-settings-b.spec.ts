import { expect, test } from "@playwright/test"
import { checkCredentialResult } from "./credential-result"
import {
  backupJob,
  deployment,
  expectSaved,
  healthyOperations,
  json,
  mockProject,
  now,
  pasteResponsePage,
  project,
  run,
  saveBar,
  saveSettings,
  steps,
} from "./deploy-fixture"
import { stillFrame } from "./risen"
import { changeRead } from "./instant-fixture"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import { expectPressBox } from "./press-box"

/**
 * Settings part B — Domains, Storage, Databases & backups, Automation, and
 * the Danger zone. `mockProject` gives every test a working project 7 /
 * environment 12; each test adds only the routes its own screen needs that
 * the shared fixture does not already answer.
 */

test.describe("Domains", () => {
  test("the configured domain shows route and certificate evidence, and edits save", async ({
    page,
  }) => {
    await mockProject(page)
    const puts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        puts.push(request.postDataJSON())
      }
    })
    await page.goto("/deploy/7/settings/domains")

    const form = page.getByRole("form", { name: "Domains" })
    await expect(form).toBeVisible()
    await expect(form.getByText("api.example.test", { exact: true })).toBeVisible()
    await expect(page.getByText("Routed here", { exact: true })).toBeVisible()
    await expect(page.getByText("Certificate valid", { exact: true })).toBeVisible()
    // The certificate's days left on its row, and no row of figures over the list.
    await expect(form.getByText("70 days left", { exact: true })).toBeVisible()
    await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
    await expect(page.getByRole("link", { name: "Open api.example.test" })).toHaveAttribute(
      "href",
      "https://api.example.test/",
    )
    // The default bind address is loopback, so the firewall notice is absent.
    await expect(page.getByText(/binds a public address/)).toHaveCount(0)

    const https = page.getByRole("button", { name: "HTTPS on api.example.test" })
    await expect(https).toHaveAttribute("aria-pressed", "true")
    await https.click()
    await expect(page.getByText("1 unsaved change", { exact: true })).toBeVisible()
    await saveSettings(page)
    await expectSaved(page)
    await expect.poll(() => puts.length).toBe(1)
    expect(puts[0].domains).toEqual([
      { hostname: "api.example.test", https: false, ownership: "managed" },
    ])
  })

  test("adding a domain checks the hostname and saves it", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/hostname**", (route) =>
      json(route, {
        hostname: "next.example.test",
        covered: true,
        certificateName: "next.example.test",
        method: "custom",
        detail: "Already covered.",
      }),
    )
    const puts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        puts.push(request.postDataJSON())
      }
    })
    await page.goto("/deploy/7/settings/domains")

    await page.getByRole("button", { name: "Add domain", exact: true }).click()
    const sheet = page.getByRole("dialog", { name: "Add domain" })
    await expect(sheet.locator(':scope > [tabindex="-1"]')).toBeFocused()
    await expect(sheet).toBeVisible()
    await sheet.getByRole("textbox", { name: "Hostname" }).fill("next.example.test")
    await sheet.getByRole("textbox", { name: "Hostname" }).press("Tab")
    await expect(sheet.getByText("HTTPS ready", { exact: true })).toBeVisible()
    await sheet.getByRole("button", { name: "Add domain", exact: true }).click()

    await expect(page.getByText("Domains saved", { exact: true })).toBeVisible()
    await expect.poll(() => puts.length).toBe(1)
    expect(puts[0].domains).toEqual([
      { hostname: "api.example.test", https: true, ownership: "managed" },
      { hostname: "next.example.test", https: true, ownership: "managed" },
    ])
  })

  test("adding a domain says it also saves the list's unsaved edits, and Cancel forgets the sheet", async ({
    page,
  }) => {
    await mockProject(page)
    await page.goto("/deploy/7/settings/domains")

    // Turning HTTPS off is a draft the row answers for: the live certificate
    // stops being its answer, and it says what the next deployment does.
    await page.getByRole("button", { name: "HTTPS on api.example.test" }).click()
    await expect(page.getByText("HTTP only on deploy", { exact: true })).toBeVisible()
    await expect(page.getByText("Certificate valid", { exact: true })).toHaveCount(0)

    await page.getByRole("button", { name: "Add domain", exact: true }).click()
    const sheet = page.getByRole("dialog", { name: "Add domain" })
    await expect(sheet.getByText("Also saves 1 unsaved change", { exact: true })).toBeVisible()
    await sheet.getByRole("textbox", { name: "Hostname" }).fill("next.example.test")
    await sheet.getByRole("switch", { name: "Ask visitors for a password" }).click()
    await sheet.getByLabel("Password", { exact: true }).fill("a-typed-secret")
    await sheet.getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(sheet).toHaveCount(0)

    await page.getByRole("button", { name: "Add domain", exact: true }).click()
    await expect(sheet.getByRole("textbox", { name: "Hostname" })).toHaveValue("")
    await expect(
      sheet.getByRole("switch", { name: "Ask visitors for a password" }),
    ).not.toBeChecked()
  })

  test("a domain refusal is shown on its own row, not just as a toast", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback()
      await route.fulfill({
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "invalid_plan",
            message: "hostname is already routed elsewhere",
            field: "domains[0]",
          },
        }),
      })
    })
    await page.goto("/deploy/7/settings/domains")
    await page.getByRole("button", { name: "HTTPS on api.example.test" }).click()
    await saveSettings(page)
    await expect(
      page
        .getByRole("list", { name: "Domains" })
        .getByText("hostname is already routed elsewhere", { exact: true }),
    ).toBeVisible()
    await expect(page.getByText("Not saved", { exact: true })).toBeVisible()
    await expect(page.getByText("Could not save domains")).toHaveCount(0)
  })

  test("a public bind address warns about the firewall", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() !== "GET") return route.fallback()
      await json(route, {
        revision: 3,
        build: { method: "recipe" },
        runtime: {
          internalPort: 3000,
          hostPort: 0,
          bindAddress: "0.0.0.0",
          strategy: "blue_green",
          mounts: [],
        },
        variables: [],
        dependencies: [],
        checks: [],
        domains: [{ hostname: "api.example.test", https: true, ownership: "managed" }],
        pending: { pending: false, desiredRevision: 3, changes: [] },
      })
    })
    await page.goto("/deploy/7/settings/domains")
    await expect(page.getByText("This environment binds a public address")).toBeVisible()
    await expect(page.getByRole("link", { name: "firewall" })).toHaveAttribute(
      "href",
      "/network/firewall",
    )
  })
})

test.describe("Redirects, access and headers", () => {
  test("a second name redirects to the first, and the route's addresses and headers save beside the runtime", async ({
    page,
  }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/hostname**", (route) =>
      json(route, { hostname: "www.api.example.test", covered: true, method: "custom" }),
    )
    const puts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        puts.push(request.postDataJSON())
      }
    })
    await page.goto("/deploy/7/settings/domains")
    await page.getByRole("button", { name: "Add domain", exact: true }).click()
    const sheet = page.getByRole("dialog", { name: "Add domain" })
    await sheet.getByRole("textbox", { name: "Hostname" }).fill("www.api.example.test")
    await sheet.getByRole("button", { name: "Add domain", exact: true }).click()
    await expect(page.getByText("Domains saved", { exact: true })).toBeVisible()

    // The menu offers the redirect only towards a name that serves the app,
    // and the row then says where it sends visitors: a fact on its line, whose
    // two choices are a layer over the row rather than a band under it. The
    // press that asked for the redirect opens both choices at once, with the
    // keyboard on the first, rather than choosing a target without a word.
    await page.getByRole("button", { name: "Actions for www.api.example.test" }).click()
    await page.getByRole("menuitem", { name: "Redirect to another domain" }).click()
    const row = page.getByRole("list", { name: "Domains" }).getByRole("listitem").nth(1)
    const sends = row.getByRole("button", {
      name: "Sends visitors from www.api.example.test to api.example.test",
    })
    await expect(sends).toContainText("· 308")
    await expect(page.getByRole("combobox", { name: "Sends visitors to" })).toHaveText(
      "api.example.test",
    )
    await expect(page.getByRole("combobox", { name: "Sends visitors to" })).toBeFocused()
    await expect(page.getByRole("combobox", { name: "Answer" })).toHaveText("Permanent · 308")
    await page.getByRole("combobox", { name: "Answer" }).click()
    await page.getByRole("option", { name: "Temporary · 307" }).click()
    await expect(sends).toContainText("· 307")
    await page.keyboard.press("Escape")

    // The route's rules are one form under the list, for every name at once.
    const access = page.getByRole("form", { name: "Access and headers" })
    await expect(access.getByText("Everyone · every domain above")).toBeVisible()
    await access.getByRole("textbox", { name: "Only these addresses" }).fill("203.0.113.7")
    await access.getByRole("button", { name: "Add to only these addresses" }).click()
    await access.getByRole("textbox", { name: "Response headers: name" }).fill("X-Robots-Tag")
    await access.getByRole("textbox", { name: "Response headers: value" }).fill("noindex")
    await access.getByRole("button", { name: "Add to response headers" }).click()
    await expect(access.getByText("Only 1 address · every domain above")).toBeVisible()
    // HSTS is offered because a served domain is HTTPS, starts at six months
    // with the subdomains, and says which domains it is sent on.
    await access.getByRole("switch", { name: "HSTS" }).click()
    await expect(access.getByText("6 months · subdomains", { exact: true })).toBeVisible()
    await expect(access.getByText(/Sent on api\.example\.test/)).toBeVisible()
    await access.getByRole("combobox", { name: "Remember for" }).click()
    await page.getByRole("option", { name: "1 year" }).click()
    await expect(access.getByText("1 year · subdomains", { exact: true })).toBeVisible()

    await saveSettings(page)
    await expectSaved(page)
    await expect.poll(() => puts.length).toBe(3)
    expect(puts[1].domains).toEqual([
      { hostname: "api.example.test", https: true, ownership: "managed" },
      {
        hostname: "www.api.example.test",
        https: true,
        ownership: "managed",
        redirectTo: "api.example.test",
        redirectCode: 307,
      },
    ])
    // The rules form writes its fields and keeps the rest of the runtime.
    const runtime = puts[2].runtime as Record<string, unknown>
    expect(runtime.allowFrom).toEqual(["203.0.113.7"])
    expect(runtime.responseHeaders).toEqual([{ name: "X-Robots-Tag", value: "noindex" }])
    expect(runtime.hsts).toEqual({ maxAge: 31536000, includeSubDomains: true })
    expect(runtime.internalPort).toBe((puts[1].runtime as Record<string, unknown>).internalPort)
    expect((puts[2].domains as unknown[]).length).toBe(2)

    // Removing the name redirected to puts the other back to serving.
    await page.getByRole("button", { name: "Actions for api.example.test" }).click()
    await page.getByRole("menuitem", { name: "Remove" }).click()
    await expect(page.getByRole("button", { name: /^Sends visitors from/ })).toHaveCount(0)
  })

  test("each domain says its own scheme, and HSTS follows the HTTPS domains", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/hostname**", (route) =>
      json(route, { hostname: "old.example.test", covered: false, method: "custom" }),
    )
    const puts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        puts.push(request.postDataJSON())
      }
    })
    await page.goto("/deploy/7/settings/domains")
    const list = page.getByRole("list", { name: "Domains" })
    // An HTTPS name is the expected answer: the line has nothing to add, and
    // what it does for plain visitors is the switch's tooltip.
    await expect(list.getByText("Plain HTTP, no redirect", { exact: true })).toHaveCount(0)
    await page.getByRole("button", { name: "HTTPS on api.example.test" }).hover()
    await expect(page.getByRole("tooltip")).toContainText("Plain HTTP is redirected to HTTPS")

    // A second name added over plain HTTP is served that way, whatever the
    // first does: its row says so, and no certificate is asked for.
    await page.getByRole("button", { name: "Add domain", exact: true }).click()
    const sheet = page.getByRole("dialog", { name: "Add domain" })
    await sheet.getByRole("textbox", { name: "Hostname" }).fill("old.example.test")
    await sheet.getByRole("button", { name: "Serve this hostname over HTTPS" }).click()
    await sheet.getByRole("button", { name: "Add domain", exact: true }).click()
    await expect(page.getByText("Domains saved", { exact: true })).toBeVisible()
    expect(puts[0].domains).toEqual([
      { hostname: "api.example.test", https: true, ownership: "managed" },
      { hostname: "old.example.test", https: false, ownership: "managed" },
    ])
    const rows = list.getByRole("listitem")
    await expect(rows.nth(0).getByText("Plain HTTP, no redirect", { exact: true })).toHaveCount(0)
    await expect(rows.nth(1).getByText("Plain HTTP, no redirect", { exact: true })).toBeVisible()

    // HSTS names the HTTPS domain it is sent on and the plain one it is not.
    const access = page.getByRole("form", { name: "Access and headers" })
    const hsts = access.getByRole("switch", { name: "HSTS" })
    await expect(hsts).toBeVisible()
    await expect(
      access.getByText(/Sent on api\.example\.test; old\.example\.test is served over plain HTTP/),
    ).toBeVisible()

    // With no served HTTPS domain left and no policy saved, there is
    // nothing to send the header on, so the control is not offered.
    await page.getByRole("button", { name: "HTTPS on api.example.test" }).click()
    await saveSettings(page)
    await expectSaved(page)
    await expect.poll(() => puts.length).toBe(2)
    expect((puts[1].domains as { https: boolean }[]).map((domain) => domain.https)).toEqual([
      false,
      false,
    ])
    await expect(rows.nth(0).getByText("Plain HTTP, no redirect", { exact: true })).toBeVisible()
    await expect(hsts).toHaveCount(0)
  })
})

test.describe("Sign-in", () => {
  test("requiring sign-in saves the auth server beside the runtime, and a refusal lands on its field", async ({
    page,
  }) => {
    await mockProject(page)
    const puts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        puts.push(request.postDataJSON())
      }
    })
    let refuse = true
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() !== "PUT" || !refuse) return route.fallback()
      refuse = false
      await route.fulfill({
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "invalid_plan",
            message: "the check address takes no query",
            field: "runtime.forwardAuth.verify",
          },
        }),
      })
    })
    await page.goto("/deploy/7/settings/domains")
    const access = page.getByRole("form", { name: "Access and headers" })
    await expect(access.getByText("Everyone · every domain above")).toBeVisible()

    // On, it starts at Authelia's usual address, and a preset address
    // follows the provider while a typed one would stay.
    await access.getByRole("switch", { name: "Require sign-in" }).click()
    const check = access.getByRole("textbox", { name: "Check address" })
    await expect(check).toHaveValue("http://127.0.0.1:9091/api/authz/auth-request")
    await access.getByRole("radio", { name: "oauth2-proxy" }).click()
    await expect(check).toHaveValue("http://127.0.0.1:4180/oauth2/auth")
    await access.getByRole("radio", { name: "Authelia" }).click()
    await check.fill("http://127.0.0.1:9091/api/authz/auth-request?x=1")
    await access.getByRole("textbox", { name: "Sign-in page" }).fill("https://auth.example.test/")
    await expect(access.getByText("Signed in through Authelia · every domain above")).toBeVisible()
    await expect(
      access.getByText(/The application is sent Remote-User and Remote-Email/),
    ).toBeVisible()

    await saveSettings(page)
    await expect(
      access.getByText("the check address takes no query", { exact: true }),
    ).toBeVisible()
    await check.fill("http://127.0.0.1:9091/api/authz/auth-request")
    await saveSettings(page)
    await expectSaved(page)
    const saved = puts.at(-1)!.runtime as Record<string, unknown>
    expect(saved.forwardAuth).toEqual({
      provider: "authelia",
      verify: "http://127.0.0.1:9091/api/authz/auth-request",
      signIn: "https://auth.example.test/",
    })
    // The form writes its fields and keeps the rest of the runtime.
    expect(saved.internalPort).toBe(3000)
    expect(saved.command).toEqual(["bun", "start"])

    // For previews only, this environment's route stays open.
    await access.getByRole("radio", { name: "Previews only" }).click()
    await expect(
      access.getByText("Everyone here · previews sign in through Authelia"),
    ).toBeVisible()
    await saveSettings(page)
    await expectSaved(page)
    expect((puts.at(-1)!.runtime as Record<string, unknown>).forwardAuth).toMatchObject({
      previewsOnly: true,
    })

    // Off, the field leaves the plan altogether.
    await access.getByRole("switch", { name: "Require sign-in" }).click()
    await saveSettings(page)
    await expectSaved(page)
    expect(puts.at(-1)!.runtime as Record<string, unknown>).not.toHaveProperty("forwardAuth")
  })

  test("a password on a domain is named before a sign-in is saved beside it", async ({ page }) => {
    const mock = await mockProject(page)
    mock.configuration().domains[0].protection = {
      username: "team",
      hash: "$2a$10$" + "a".repeat(53),
    }
    await page.goto("/deploy/7/settings/domains")
    const access = page.getByRole("form", { name: "Access and headers" })
    await access.getByRole("switch", { name: "Require sign-in" }).click()
    await expect(
      access.getByText(
        "Signing in replaces the password on api.example.test. Remove it under the domain first.",
      ),
    ).toBeVisible()
    await access.getByRole("radio", { name: "Previews only" }).click()
    await expect(access.getByText(/Signing in replaces the password/)).toHaveCount(0)
  })

  test("sign-in, for the pull request @shots", async ({ page }) => {
    test.skip(!process.env.JD_SHOTS, "JD_SHOTS names the directory the pictures go in")
    // The whole page, so the form is seen under the domains it applies to.
    const shot = (name: string) =>
      page.screenshot({
        path: `${process.env.JD_SHOTS}/${name}`,
        fullPage: true,
        animations: "disabled",
      })
    const mock = await mockProject(page)
    Object.assign(mock.configuration().runtime, {
      allowFrom: ["10.0.0.0/8"],
      forwardAuth: {
        provider: "authelia",
        verify: "http://127.0.0.1:9091/api/authz/auth-request",
        signIn: "https://auth.example.test/",
      },
    })
    const access = page.getByRole("form", { name: "Access and headers" })
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto("/deploy/7/settings/domains")
      await expect(access.getByText("Only 1 address, signed in through Authelia")).toBeVisible()
      await access.evaluate((element) => element.scrollIntoView({ block: "start" }))
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
      ).toBe(false)
      await shot(`deploy-sign-in-${width}.png`)
    }
    await page.setViewportSize({ width: 1280, height: 900 })
    await access.getByRole("radio", { name: "Previews only" }).click()
    await expect(
      access.getByText("Only 1 address here · previews sign in through Authelia"),
    ).toBeVisible()
    await shot("deploy-sign-in-previews-1280.png")
  })
})

test.describe("Tailnet only", () => {
  const tailnetOperations = {
    ...healthyOperations,
    domains: { status: "available" as const, domains: [] },
    tailnet: {
      url: "https://box.tail1234.ts.net:21003",
      port: 21003,
      published: true,
      allow: ["alice@example.com", "tag:ci"],
      gate: "caddy" as const,
      gateRunning: true,
    },
  }

  test("turning it on says what goes, reads every login, and saves the list without the public route", async ({
    page,
  }) => {
    await mockProject(page)
    const puts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        puts.push(request.postDataJSON())
      }
    })
    await page.goto("/deploy/7/settings/domains")
    const tailnet = page.getByRole("form", { name: "Tailnet" })
    await expect(tailnet.getByText("Off · answers on its public domains")).toBeVisible()

    await tailnet.getByRole("switch", { name: "Tailnet only" }).click()
    await expect(
      tailnet.getByText(
        "Saving also takes away the domain api.example.test: a tailnet-only environment has no public route.",
      ),
    ).toBeVisible()
    await expect(tailnet.getByText("Not saved yet", { exact: true })).toBeVisible()
    await expect(tailnet.getByText("Everyone on the tailnet", { exact: true })).toBeVisible()

    // Each entry is read as the server reads it before it joins the list.
    const who = tailnet.getByRole("textbox", { name: "Who may open it" })
    await who.fill("alice")
    await who.press("Enter")
    await expect(
      tailnet.getByText(
        "alice is neither a Tailscale login (user@example.com) nor a tag (tag:name)",
      ),
    ).toBeVisible()
    await who.fill("Alice@Example.com")
    await who.press("Enter")
    await who.fill("tag:ci")
    await tailnet.getByRole("button", { name: "Add to who may open it" }).click()
    await who.fill("ALICE@example.com")
    await who.press("Enter")
    await expect(tailnet.getByText("alice@example.com is already on the list")).toBeVisible()
    const list = tailnet.getByRole("list", { name: "Who may open it" })
    await expect(list.getByRole("listitem")).toHaveText(["alice@example.com", "tag:ci"])
    await expect(tailnet.getByText("Only 2 logins and tags")).toBeVisible()
    await expect(tailnet.getByText(/The application is told X-Tailnet-Login/)).toBeVisible()

    await saveSettings(page)
    await expectSaved(page)
    const saved = puts.at(-1)!
    expect(saved.domains).toEqual([])
    const runtime = saved.runtime as Record<string, unknown>
    expect(runtime.tailnet).toEqual({ allow: ["alice@example.com", "tag:ci"] })
    // The form writes the publication and keeps the rest of the runtime.
    expect(runtime.internalPort).toBe(3000)
    expect(runtime.command).toEqual(["bun", "start"])
    // Saved tailnet-only, the public route's forms are gone with the route.
    await expect(page.getByRole("form", { name: "Domains" })).toHaveCount(0)
    await expect(page.getByRole("form", { name: "Access and headers" })).toHaveCount(0)
  })

  test("a tailnet-only environment shows its address and who opens it, and edits the list", async ({
    page,
  }) => {
    const mock = await mockProject(page, { operations: tailnetOperations })
    mock.configuration().domains = []
    Object.assign(mock.configuration().runtime, {
      tailnet: { allow: ["alice@example.com", "tag:ci"] },
    })
    const puts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        puts.push(request.postDataJSON())
      }
    })
    await page.goto("/deploy/7/settings/domains")
    const tailnet = page.getByRole("form", { name: "Tailnet" })
    await expect(tailnet.getByRole("switch", { name: "Tailnet only" })).toBeChecked()
    await expect(
      page.getByRole("link", { name: "Open box.tail1234.ts.net:21003" }),
    ).toHaveAttribute("href", "https://box.tail1234.ts.net:21003")
    await expect(tailnet.getByText("Published on the tailnet", { exact: true })).toBeVisible()
    await expect(
      tailnet.getByText("Checked by the dashboard's own Caddy on loopback"),
    ).toBeVisible()
    await expect(page.getByRole("form", { name: "Domains" })).toHaveCount(0)

    await tailnet.getByRole("button", { name: "Remove tag:ci" }).click()
    await expect(tailnet.getByText("Only alice@example.com", { exact: true })).toBeVisible()
    await saveSettings(page)
    await expectSaved(page)
    expect((puts.at(-1)!.runtime as Record<string, unknown>).tailnet).toEqual({
      allow: ["alice@example.com"],
    })

    // Off, the publication leaves the plan, and the public domains come back.
    await tailnet.getByRole("switch", { name: "Tailnet only" }).click()
    await saveSettings(page)
    await expectSaved(page)
    expect(puts.at(-1)!.runtime as Record<string, unknown>).not.toHaveProperty("tailnet")
    await expect(page.getByRole("form", { name: "Domains" })).toBeVisible()
  })

  test("the overview draws the tailnet address and who may open it", async ({ page }) => {
    const mock = await mockProject(page, { operations: tailnetOperations })
    mock.configuration().domains = []
    await page.goto("/deploy/7")
    const wiring = page.getByRole("list", { name: "How the project is wired" })
    await expect(wiring.getByText("Tailnet only", { exact: true })).toBeVisible()
    await expect(
      wiring.getByRole("link", { name: /box\.tail1234\.ts\.net:21003/ }),
    ).toHaveAttribute("href", "https://box.tail1234.ts.net:21003")
    await expect(wiring.getByText("alice@example.com", { exact: true })).toBeVisible()
    await expect(wiring.getByText("tag:ci", { exact: true })).toBeVisible()
    await expect(wiring.getByText("· checked by the dashboard's Caddy")).toBeVisible()
  })

  test("tailnet only, for the pull request @shots", async ({ page }) => {
    test.skip(!process.env.JD_SHOTS, "JD_SHOTS names the directory the pictures go in")
    const shot = (name: string) =>
      page.screenshot({
        path: `${process.env.JD_SHOTS}/${name}`,
        fullPage: true,
        animations: "disabled",
      })
    const mock = await mockProject(page, { operations: tailnetOperations })
    mock.configuration().domains = []
    Object.assign(mock.configuration().runtime, {
      tailnet: { allow: ["alice@example.com", "tag:ci"] },
    })
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto("/deploy/7/settings/domains")
      await expect(page.getByText("Published on the tailnet", { exact: true })).toBeVisible()
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
      ).toBe(false)
      await shot(`tailnet-domains-${width}.png`)
      await page.goto("/deploy/7")
      await expect(page.getByText("Tailnet only", { exact: true })).toBeVisible()
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
      ).toBe(false)
      await shot(`tailnet-overview-${width}.png`)
    }
    // The switch on a public environment, with what saving it takes away.
    mock.configuration().domains = [
      { hostname: "api.example.test", https: true, ownership: "managed" },
    ]
    delete (mock.configuration().runtime as Record<string, unknown>).tailnet
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto("/deploy/7/settings/domains")
    const tailnet = page.getByRole("form", { name: "Tailnet" })
    await tailnet.getByRole("switch", { name: "Tailnet only" }).click()
    await tailnet.getByRole("textbox", { name: "Who may open it" }).fill("bob")
    await tailnet.getByRole("textbox", { name: "Who may open it" }).press("Enter")
    await tailnet.evaluate((element) => element.scrollIntoView({ block: "start" }))
    await shot("tailnet-switch-1280.png")
  })
})

test.describe("Maintenance and error pages", () => {
  test("a page draft belongs to one response in one deployment environment until reset", async ({
    page,
  }) => {
    await mockProject(page, { normalized: true, runtimePlan: { errorPages: [502] } })
    const writes: string[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().includes("/pages/"))
        writes.push(request.url())
    })
    await page.goto("/deploy/7/settings/domains")
    const pages = page.getByRole("form", { name: "Maintenance page and error pages" })
    const gateway = pages.getByRole("button", { name: "Edit 502 Bad gateway" })
    await gateway.click()
    const editor = page.getByRole("dialog", { name: /502 Bad gateway · api\.example\.test/ })
    const lines = editor.locator(".monaco-editor .view-lines")
    await expect(lines).toContainText("Shipped", { timeout: 20_000 })
    await lines.click()
    await pasteResponsePage(page, "<h1>Gateway-draft</h1>")
    await expect(editor.getByTitle("Preview of 502 Bad gateway")).toHaveAttribute(
      "srcdoc",
      "<h1>Gateway-draft</h1>",
    )
    await editor.getByRole("button", { name: "Cancel" }).click()
    await pages.getByRole("button", { name: "Edit Maintenance page" }).click()
    const maintenance = page.getByRole("dialog", { name: /Maintenance page · api\.example\.test/ })
    await expect(maintenance.getByTitle("Preview of Maintenance page")).toHaveAttribute(
      "srcdoc",
      /Shipped maintenance page/,
    )
    await maintenance.getByRole("button", { name: "Cancel" }).click()
    await gateway.click()
    await expect(lines).toContainText("Gateway-draft")
    await editor.getByRole("button", { name: "Reset draft" }).click()
    const discard = page.getByRole("dialog", { name: "Discard changes?" })
    await expect(discard).toContainText("502 Bad gateway")
    await discard.getByRole("button", { name: "Keep editing" }).click()
    await expect(lines).toContainText("Gateway-draft")
    await editor.getByRole("button", { name: "Reset draft" }).click()
    await discard.getByRole("button", { name: "Discard", exact: true }).click()
    await expect(editor.getByTitle("Preview of 502 Bad gateway")).toHaveAttribute(
      "srcdoc",
      /Shipped 502 page/,
    )
    expect(writes).toEqual([])
  })

  test("the switch applies at once, and who is let past and the pages save beside the runtime", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const mock = await mockProject(page)
    const configurationPuts: Record<string, unknown>[] = []
    const switchPuts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() !== "PUT") return
      if (request.url().endsWith("/configuration")) configurationPuts.push(request.postDataJSON())
      if (request.url().endsWith("/maintenance")) switchPuts.push(request.postDataJSON())
    })
    await page.goto("/deploy/7/settings/domains")

    // The switch is its own form, which the bar saves at once.
    const maintenance = page.getByRole("form", { name: "Maintenance", exact: true })
    await expect(maintenance.getByText("Off · visitors reach the application")).toBeVisible()
    await expect(
      maintenance.getByText("Switches as soon as you save, without a deployment."),
    ).toBeVisible()
    await expect(page.getByText(/^Hard to undo\./)).toBeVisible()
    await maintenance.getByRole("switch", { name: "Answer with the maintenance page" }).click()
    await expect(saveBar(page)).toContainText("Maintenance · Applies immediately")
    await saveSettings(page)
    await expectSaved(page)
    expect(switchPuts).toEqual([{ on: true }])
    expect(configurationPuts).toHaveLength(0)
    await expect(maintenance.getByText(/On · visitors get the maintenance page/)).toBeVisible()
    await expect(maintenance.getByText("In maintenance", { exact: true })).toBeVisible()

    // Who is let past and the pages are the route's, written into the plan.
    const pages = page.getByRole("form", { name: "Maintenance page and error pages" })
    await expect(pages.getByText("Nobody let past · no Retry-After")).toBeVisible()
    await expect(pages.getByText("The proxy's own pages")).toBeVisible()
    await expect(pages.getByText(/The app may see a different IP/)).toBeVisible()
    await expect(pages.getByText("0 or blank omits the header.")).toBeVisible()
    await expect(pages.getByText(/The default page retries every 5 seconds/)).toBeVisible()
    await expect(pages.getByText(/Page edits apply on the next matching request/)).toContainText(
      "Retry-After change on the next deployment",
    )
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await pages.getByRole("textbox", { name: "Bypass maintenance" }).fill("203.0.113.7")
    await pages.getByRole("button", { name: "Add to bypass maintenance" }).click()
    const retry = pages.getByRole("textbox", { name: "Retry after (seconds)" })
    await retry.fill("an hour")
    await expect(pages.getByText("Whole seconds, at most 86400 (a day).")).toBeVisible()
    await retry.fill("120")
    await pages.getByRole("switch", { name: "Own 502 Bad gateway page" }).click()
    await pages.getByRole("switch", { name: "Replace the application's own error pages" }).click()
    await expect(saveBar(page)).toContainText("Applies on your next deployment")
    await saveSettings(page)
    await expectSaved(page)
    const runtime = configurationPuts.at(-1)!.runtime as Record<string, unknown>
    expect(runtime.maintenance).toEqual({ retryAfter: 120, bypassFrom: ["203.0.113.7"] })
    expect(runtime.errorPages).toEqual([502])
    expect(runtime.interceptErrors).toBe(true)
    // The form writes its fields and keeps the rest of the runtime.
    expect(runtime.internalPort).toBe(3000)
    expect(runtime.command).toEqual(["bun", "start"])
    expect(mock.configuration().runtime.maintenance).toEqual(runtime.maintenance)
    await expect(pages.getByText("1 address let past · Retry-After 120s")).toBeVisible()
    await expect(pages.getByText("Own 502 page · the application's too")).toBeVisible()

    // A saved page opens beside a preview of what visitors get.
    await pages.getByRole("button", { name: "Edit 502 Bad gateway" }).click()
    const editor = page.getByRole("dialog", { name: /502 Bad gateway/ })
    await expect(editor.getByTitle("Preview of 502 Bad gateway")).toBeVisible()
    await editor.getByRole("button", { name: "Cancel" }).click()

    // No page chosen, the fields leave the plan, and so does replacing the
    // application's own.
    await pages.getByRole("switch", { name: "Own 502 Bad gateway page" }).click()
    await expect(
      pages.getByRole("switch", { name: "Replace the application's own error pages" }),
    ).toHaveCount(0)
    await saveSettings(page)
    await expectSaved(page)
    const cleared = configurationPuts.at(-1)!.runtime as Record<string, unknown>
    expect(cleared).not.toHaveProperty("errorPages")
    expect(cleared).not.toHaveProperty("interceptErrors")

    // Off again, at once.
    await maintenance.getByRole("switch", { name: "Answer with the maintenance page" }).click()
    await saveSettings(page)
    await expectSaved(page)
    expect(switchPuts.at(-1)).toEqual({ on: false })
    await expect(maintenance.getByText("Off · visitors reach the application")).toBeVisible()
  })

  test("a route written before the switch says to deploy once, and cannot be switched on", async ({
    page,
  }) => {
    const mock = await mockProject(page)
    mock.setMaintenance({ ready: false })
    await page.goto("/deploy/7/settings/domains")
    const maintenance = page.getByRole("form", { name: "Maintenance", exact: true })
    await expect(maintenance.getByText("Switches at once after the next deployment")).toBeVisible()
    await expect(maintenance.getByText(/Switches as soon as you save/)).toHaveCount(0)
    await expect(
      maintenance.getByText(/Deploy once, and from then on it switches at once/),
    ).toBeVisible()
    await expect(
      maintenance.getByRole("switch", { name: "Answer with the maintenance page" }),
    ).toBeDisabled()
  })

  test("maintenance and error pages, for the pull request @shots", async ({ page }) => {
    test.skip(!process.env.JD_SHOTS, "JD_SHOTS names the directory the pictures go in")
    const shot = (name: string) =>
      page.screenshot({ path: `${process.env.JD_SHOTS}/${name}`, animations: "disabled" })
    const mock = await mockProject(page)
    Object.assign(mock.configuration().runtime, {
      maintenance: { retryAfter: 300, bypassFrom: ["203.0.113.7"] },
      errorPages: [404, 502],
      interceptErrors: true,
    })
    const maintenance = page.getByRole("form", { name: "Maintenance", exact: true })
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 1100 })
      await page.goto("/deploy/7/settings/domains")
      await expect(maintenance.getByText("Off · visitors reach the application")).toBeVisible()
      await maintenance.evaluate((element) => element.scrollIntoView({ block: "start" }))
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
      ).toBe(false)
      await shot(`deploy-maintenance-off-${width}.png`)
    }
    await page.setViewportSize({ width: 1280, height: 1100 })
    await maintenance.getByRole("switch", { name: "Answer with the maintenance page" }).click()
    await maintenance.evaluate((element) => element.scrollIntoView({ block: "start" }))
    await shot("deploy-maintenance-switching-1280.png")
    await saveSettings(page)
    await expectSaved(page)
    await expect(maintenance.getByText("In maintenance", { exact: true })).toBeVisible()
    await maintenance.evaluate((element) => element.scrollIntoView({ block: "start" }))
    await shot("deploy-maintenance-on-1280.png")
  })
})

test.describe("Storage", () => {
  test("mounts render, a new one saves, and evidence reflects operations", async ({ page }) => {
    await mockProject(page)
    const puts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        puts.push(request.postDataJSON())
      }
    })
    await page.goto("/deploy/7/settings/storage")

    await expect(page.getByRole("heading", { name: "Persistent mounts" })).toBeVisible()
    await expect(page.getByRole("textbox", { name: "Source" })).toHaveValue("api-data")
    await expect(page.getByRole("textbox", { name: "Container path" })).toHaveValue("/data")

    await page.getByRole("button", { name: "Add mount", exact: true }).click()
    const sources = page.getByRole("textbox", { name: "Source" })
    const targets = page.getByRole("textbox", { name: "Container path" })
    await sources.nth(1).fill("cache")
    await targets.nth(1).fill("/cache")
    // Read-only is the binary inside the container path's own edge.
    await page.getByRole("button", { name: "Read only" }).nth(1).click()
    // The source says which kind of thing it names as it is typed.
    await expect(
      page.getByRole("list", { name: "Mounts" }).getByText("volume", { exact: true }),
    ).toHaveCount(2)

    await saveSettings(page)
    await expectSaved(page)
    await expect.poll(() => puts.length).toBe(1)
    expect(puts[0].runtime).toMatchObject({
      mounts: [
        { source: "api-data", target: "/data", ownership: "linked" },
        { source: "cache", target: "/cache", ownership: "linked", readOnly: true },
      ],
    })

    await expect(page.getByRole("heading", { name: "In the live release" })).toBeVisible()
    const evidence = page.getByRole("list", { name: "In the live release" })
    await expect(evidence.getByText("/data", { exact: true })).toBeVisible()
    await expect(evidence.getByText("Present", { exact: true })).toBeVisible()
    await expect(evidence.getByText("volume", { exact: true })).toBeVisible()
    await expect(evidence.getByRole("link", { name: "Open the volume" })).toHaveAttribute(
      "href",
      "/docker/volumes/api-data",
    )
  })

  test("a mount refusal is shown on its own row, not just as a toast", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback()
      await route.fulfill({
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "invalid_plan",
            message: "target path must be absolute",
            field: "runtime.mounts[0]",
          },
        }),
      })
    })
    await page.goto("/deploy/7/settings/storage")
    await page.getByRole("textbox", { name: "Container path" }).fill("relative/path")
    await saveSettings(page)
    await expect(page.getByText("target path must be absolute", { exact: true })).toBeVisible()
    await expect(page.getByText("Could not save storage")).toHaveCount(0)
  })
})

test.describe("Databases & backups", () => {
  // DATABASE_URL held this server's address and the port the database's
  // container is published on, written out at creation: no link, no binding,
  // and the page said no database was linked to an application using one.
  test("a database a variable reaches by its address is drawn as a card", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/database-addresses", (route) =>
      json(route, [
        {
          connectionId: 19,
          name: "Decor",
          driver: "postgres",
          database: "app",
          variables: ["DATABASE_URL"],
        },
      ]),
    )
    await page.goto("/deploy/7/settings/databases")

    const linked = page.getByRole("list", { name: "Linked databases" })
    await expect(linked).toBeVisible()
    await expect(page.getByText("No database is linked", { exact: false })).toHaveCount(0)
    await expect(page.getByRole("link", { name: "Decor", exact: true })).toHaveAttribute(
      "href",
      "/databases/19",
    )
    await expect(linked.getByText("Reached by address", { exact: true })).toBeVisible()
    await expect(linked.getByRole("link", { name: "DATABASE_URL", exact: true })).toBeVisible()
  })

  test("linking an existing database saves the dependency and the variable, then can be removed", async ({
    page,
  }) => {
    await mockProject(page)
    await page.route("**/api/v1/databases/", (route) =>
      json(route, [{ id: 9, name: "orders-db", driver: "postgres" }]),
    )
    await page.route("**/api/v1/databases/9/url**", (route) =>
      json(route, { id: 9, name: "orders-db", driver: "postgres", reference: "${{database.9}}" }),
    )
    let links: Record<string, unknown>[] = []
    await page.route("**/api/v1/deploy/7/environments/12/database-links", (route) =>
      json(route, links),
    )
    const configPuts: Record<string, unknown>[] = []
    const variablePuts: { url: string; body: Record<string, unknown> }[] = []
    page.on("request", (request) => {
      if (request.method() !== "PUT") return
      if (request.url().endsWith("/configuration")) configPuts.push(request.postDataJSON())
      else if (request.url().includes("/variables/"))
        variablePuts.push({ url: request.url(), body: request.postDataJSON() })
    })
    await page.goto("/deploy/7/settings/databases")

    await expect(page.getByRole("heading", { name: "Linked databases" })).toBeVisible()
    await expect(page.getByText("No database is linked", { exact: false })).toBeVisible()

    await page.getByRole("button", { name: "Add database", exact: true }).click()
    await page.getByRole("button", { name: "Use existing", exact: true }).click()
    // The link now exists on the server; the row appears once the page refreshes.
    links = [
      {
        connectionId: 9,
        name: "orders-db",
        driver: "postgres",
        database: "orders",
        network: "jd-e12-db-abc",
        hostname: "db-9.jd.internal",
        status: "connected",
        checkedAt: now,
      },
    ]
    // A saved connection is a row you take, drawn as its engine; taking it is the advance.
    await page.getByRole("button", { name: "Connect orders-db", exact: true }).click()

    await expect(page.getByText("Database linked", { exact: true })).toBeVisible()
    await expect.poll(() => configPuts.length).toBe(1)
    expect(configPuts[0].dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "database",
          ownership: "linked",
          resourceKind: "database_connection",
          resourceId: "9",
        }),
        expect.objectContaining({ kind: "backup" }),
      ]),
    )
    await expect.poll(() => variablePuts.length).toBe(1)
    expect(variablePuts[0].url).toContain("/variables/DATABASE_URL")
    // A new variable reaches the build too, the way a database linked while
    // creating the project does: a static env import or Prisma's config reads it there.
    // The link goes as a reference: sent as a value, the server kept the characters.
    expect(variablePuts[0].body).toMatchObject({
      reference: "${{database.9}}",
      sensitivity: "secret",
      scopes: ["runtime", "build"],
    })
    expect(variablePuts[0].body).not.toHaveProperty("value")

    const orders = page.getByRole("link", { name: "orders-db", exact: true })
    await expect(orders).toHaveAttribute("href", "/databases/9")
    await expect(page.getByText("db-9.jd.internal", { exact: true })).toBeVisible()
    await expect(page.getByText("Connected", { exact: true })).toBeVisible()
    // The engine is spelled out on its card, not as the driver key, and no
    // picture draws how the application reaches it.
    await expect(
      page.getByRole("list", { name: "Linked databases" }).getByText("PostgreSQL", { exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole("list", { name: "How the application reaches its databases" }),
    ).toHaveCount(0)

    const variableDeletes: string[] = []
    await page.route("**/api/v1/deploy/7/environments/12/variables/**", async (route) => {
      if (route.request().method() !== "DELETE") return route.fallback()
      variableDeletes.push(route.request().url())
      await json(route, { desiredRevision: 4 })
    })
    await page.getByRole("button", { name: "Actions for orders-db" }).click()
    await page.getByRole("menuitem", { name: "Remove database" }).click()
    // The link was written as the reference it is, so the page names the
    // variable that carries it, which goes with the link. Written as text it
    // had no carrier and stayed behind.
    await expect(page.getByText("DATABASE_URL carries this database")).toBeVisible()
    await page.getByRole("button", { name: "Remove the link and its variables" }).click()
    await expect.poll(() => variableDeletes.length).toBe(1)
    expect(variableDeletes[0]).toContain("/variables/DATABASE_URL")
    await expect.poll(() => configPuts.length).toBe(2)
    expect(configPuts[1].dependencies).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "backup" })]),
    )
    expect(configPuts[1].dependencies).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "database" })]),
    )
  })

  test("backup dependency fields save, and gate evidence renders from the latest run", async ({
    page,
  }) => {
    await mockProject(page)
    await page.route("**/api/v1/backups/", (route) =>
      json(route, [
        backupJob({ id: 4, name: "Nightly snapshot", lastSuccessAt: now, nextRun: now }),
        backupJob({ id: 5, name: "Weekly full" }),
      ]),
    )
    await page.route("**/api/v1/deploy/7/runs/84", async (route) => {
      if (route.request().method() !== "GET") return route.fallback()
      await json(route, {
        run,
        steps: steps.map((step) =>
          step.key === "backup_gate"
            ? {
                ...step,
                evidence: {
                  backups: [
                    {
                      jobId: 4,
                      runId: 201,
                      status: "success",
                      fresh: true,
                      restoreTested: false,
                      endedAt: now,
                    },
                  ],
                },
              }
            : step,
        ),
      })
    })
    const puts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        puts.push(request.postDataJSON())
      }
    })
    await page.goto("/deploy/7/settings/databases")

    // A chosen job is the Backups page's own card, which opens the job.
    await expect(
      page.getByRole("link", { name: "Open the backup job Nightly snapshot" }),
    ).toHaveAttribute("href", "/backups/4")
    const requiredSwitch = page.getByRole("switch", { name: "Backup before deploy" })
    await expect(requiredSwitch).toBeChecked()
    const restoreSwitch = page.getByRole("switch", { name: "Require restore evidence" })
    await expect(restoreSwitch).not.toBeChecked()
    await expect(page.getByRole("spinbutton", { name: "Maximum age" })).toHaveValue("24")

    await restoreSwitch.click()
    await page.getByRole("spinbutton", { name: "Maximum age" }).fill("12")
    await saveSettings(page)
    await expectSaved(page)
    await expect.poll(() => puts.length).toBe(1)
    expect(puts[0].dependencies).toEqual([
      expect.objectContaining({
        kind: "backup",
        resourceId: "4",
        config: expect.objectContaining({ requireRestoreTest: true, maxAgeSeconds: 43200 }),
      }),
    ])

    await expect(page.getByRole("heading", { name: "Latest backup gate evidence" })).toBeVisible()
    // The gate names the job rather than its number now that the page holds
    // the job list it is gating on.
    await expect(page.getByText("Nightly snapshot").first()).toBeVisible()
    await expect(page.getByText("#201", { exact: true })).toBeVisible()

    // The job's own facts are on its row, and the live release's observation
    // of it folds onto the same row rather than into a second panel below.
    await expect(page.getByText("Observed · last run success")).toBeVisible()
    await expect(page.getByRole("link", { name: "Open the backup job" })).toHaveAttribute(
      "href",
      "/backups/4",
    )
  })

  /**
   * A refused gate's detail says which volume and what can be done, and the
   * card has one line for it: the whole sentence is the hover of what shows,
   * so the reader is never left with half of it.
   */
  test("a refused gate's detail is whole on hover where its card cuts it", async ({ page }) => {
    const detail =
      "persistent volume media keeps its files on a network share, which no backup job here can cover; remove the backup policy or keep its files in a folder on this server"
    await mockProject(page)
    await page.route("**/api/v1/backups/", (route) =>
      json(route, [
        backupJob({ id: 4, name: "Nightly snapshot", lastSuccessAt: now, nextRun: now }),
      ]),
    )
    await page.route("**/api/v1/deploy/7/runs/84", async (route) => {
      if (route.request().method() !== "GET") return route.fallback()
      await json(route, {
        run,
        steps: steps.map((step) =>
          step.key === "backup_gate"
            ? {
                ...step,
                state: "failed",
                evidence: {
                  backups: [
                    { jobId: 4, status: "unavailable", fresh: false, restoreTested: false, detail },
                  ],
                },
              }
            : step,
        ),
      })
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/deploy/7/settings/databases")
    const evidence = page.getByRole("list", { name: "Latest backup gate evidence" })
    await expect(evidence.getByTitle(detail, { exact: true })).toHaveText(detail)
  })

  test("saved backup and volume choices stay visible while the lists load", async ({ page }) => {
    await mockProject(page, { showcase: true })
    let release = () => {}
    const held = new Promise<void>((done) => (release = done))
    await page.route(
      ({ pathname }) => ["/api/v1/backups/", "/api/v1/docker/volumes/"].includes(pathname),
      async (route) => {
        await held
        await route.fallback()
      },
    )
    await page.goto("/deploy/7/settings/databases")
    const job = page.getByRole("combobox", { name: "Backup job", exact: true })
    const volume = page.getByRole("combobox", { name: "Volume", exact: true })
    try {
      await expect(job).toBeDisabled()
      await expect(job).toHaveText("Job #4")
      await expect(volume).toBeDisabled()
      await expect(volume).toHaveText("api-data")
    } finally {
      release()
    }
    await expect(page.getByRole("link", { name: "Open the backup job api-nightly" })).toBeVisible()
    await expect(volume).toBeEnabled()
    await expect(volume).toHaveText("api-data")
  })

  test("a volume dependency can be added and saved", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/docker/volumes/", (route) =>
      json(route, [
        {
          name: "media-cache",
          driver: "local",
          mountpoint: "/var/lib/docker/volumes/media-cache/_data",
          createdAt: now,
          scope: "local",
          labels: {},
          size: 0,
          refCount: 0,
          inUse: true,
        },
      ]),
    )
    const puts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        puts.push(request.postDataJSON())
      }
    })
    await page.goto("/deploy/7/settings/databases")

    await page.getByRole("button", { name: "Add volume", exact: true }).click()
    await page.getByRole("combobox", { name: "Volume" }).click()
    await page.getByRole("option", { name: "media-cache", exact: true }).click()
    await saveSettings(page)

    await expectSaved(page)
    await expect.poll(() => puts.length).toBe(1)
    expect(puts[0].dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "storage",
          ownership: "linked",
          resourceKind: "docker_volume",
          resourceId: "media-cache",
        }),
      ]),
    )
  })

  test("removing a database does not commit an unsaved, half-filled dependency row", async ({
    page,
  }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() !== "GET") return route.fallback()
      await json(route, {
        revision: 3,
        build: { method: "recipe" },
        runtime: {
          internalPort: 3000,
          hostPort: 0,
          bindAddress: "127.0.0.1",
          strategy: "blue_green",
          mounts: [],
        },
        variables: [],
        dependencies: [
          {
            kind: "database",
            ownership: "linked",
            resourceKind: "database_connection",
            resourceId: "9",
            config: {},
          },
        ],
        checks: [],
        domains: [],
        pending: { pending: false, desiredRevision: 3, changes: [] },
      })
    })
    const puts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        puts.push(request.postDataJSON())
      }
    })
    await page.goto("/deploy/7/settings/databases")

    // An unfinished "Add backup" row — never saved.
    await page.getByRole("button", { name: "Add backup", exact: true }).click()
    await expect(page.getByRole("combobox", { name: "Backup job" })).toBeVisible()

    await page.getByRole("button", { name: "Actions for Database 9" }).click()
    await page.getByRole("menuitem", { name: "Remove database" }).click()
    await expect(page.getByText("Dependencies saved", { exact: true })).toBeVisible()
    await expect.poll(() => puts.length).toBe(1)
    expect(puts[0].dependencies).toEqual([])
  })
})

/**
 * The configuration a linked project is in: one database dependency, one
 * variable carrying it as a typed reference, and the binding observed.
 */
async function mockLinkedDatabase(
  page: import("@playwright/test").Page,
  options: {
    status?: string
    detail?: string
    variables?: Record<string, unknown>[]
    dependencies?: Record<string, unknown>[]
  } = {},
) {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/environments/12/database-links", (route) =>
    json(route, [
      {
        connectionId: 9,
        name: "orders-db",
        driver: "postgres",
        database: "orders",
        network: "jd-e12-db-abc",
        hostname: "db-9.jd.internal",
        status: options.status ?? "connected",
        detail: options.detail,
        checkedAt: now,
      },
    ]),
  )
  await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await json(route, {
      revision: 3,
      build: { method: "recipe" },
      runtime: {
        internalPort: 3000,
        hostPort: 0,
        bindAddress: "127.0.0.1",
        strategy: "blue_green",
        mounts: [],
      },
      variables: options.variables ?? [
        {
          name: "DATABASE_URL",
          revision: 1,
          sensitivity: "secret",
          scopes: ["runtime"],
          masked: "••••••••",
          valueDigest: `sha256:${"1".repeat(64)}`,
          reference: { kind: "database", target: "9" },
          pending: false,
          createdBy: "operator",
          createdAt: now,
          environmentId: 12,
          desiredRevision: 3,
        },
      ],
      dependencies: options.dependencies ?? [
        {
          kind: "database",
          ownership: "linked",
          resourceKind: "database_connection",
          resourceId: "9",
          config: {},
        },
      ],
      checks: [],
      domains: [],
      pending: { pending: false, desiredRevision: 3, changes: [] },
    })
  })
}

test.describe("Databases & backups evidence", () => {
  test("the link's card reports its state, and a missing policy is said with a way to one", async ({
    page,
  }) => {
    await mockLinkedDatabase(page)
    await page.route("**/api/v1/backups/", (route) => json(route, []))
    await page.goto("/deploy/7/settings/databases")

    const linked = page.getByRole("list", { name: "Linked databases" })
    await expect(linked.getByText("Connected", { exact: true })).toBeVisible()
    // No row of figures over the sections: the link's state is its card's,
    // and a linked database with no backup policy at all is the head's to say
    // — the gate would refuse nothing, and nothing is kept.
    await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
    await expect(page.getByText("Persistent storage is not a backup")).toBeVisible()
    await expect(page.getByRole("link", { name: "Back up orders-db" })).toHaveAttribute(
      "href",
      "/backups/new?database=9",
    )
  })

  test("at double text size the preview branch choices fit their own labels", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 770 })
    await mockLinkedDatabase(page)
    await page.route("**/api/v1/backups/", (route) => json(route, []))
    await page.goto("/deploy/7/settings/databases")
    const masked = page.getByRole("radio", { name: "A masked branch" })
    const group = page.locator("[data-slot=toggle-group]").filter({ has: masked })
    await expect(masked).toBeVisible()
    // Filling the width keeps the same track height as an ordinary small segment group.
    await expect(group).toHaveCSS("height", "32px")
    await page.addStyleTag({ content: "html{font-size:200% !important}" })
    await page.evaluate(() => document.fonts.ready)
    const choices = group.getByRole("radio")
    await expect(choices).toHaveCount(3)
    expect(
      await choices.evaluateAll((items) =>
        items.every((item) => item.scrollWidth <= item.clientWidth + 1),
      ),
    ).toBe(true)
    await choices.first().focus()
    await page.keyboard.press("End")
    await expect(masked).toBeFocused()
    await page.keyboard.press("Space")
    await expect(masked).toBeChecked()
    await expect(masked).toBeInViewport({ ratio: 0.99 })
    await expect(page.getByRole("textbox", { name: "Columns of orders-db to mask" })).toBeVisible()
  })

  test("what a linked database gives previews is saved apart: a branch, masked by the columns named", async ({
    page,
  }, testInfo) => {
    await mockLinkedDatabase(page)
    await page.route("**/api/v1/backups/", (route) => json(route, []))
    await page.route("**/api/v1/deploy/7/environments/12/database-links/9/previews", (route) =>
      json(route, {
        connectionId: 9,
        mode: "masked",
        maskedColumns: ["users.email", "users.phone"],
      }),
    )
    const saved = page.waitForRequest(
      (request) =>
        request.url().endsWith("/deploy/7/environments/12/database-links/9/previews") &&
        request.method() === "PUT",
    )
    await page.goto("/deploy/7/settings/databases")
    await expect(page.getByRole("heading", { name: "Preview databases" })).toBeVisible()
    await expect(page.getByText("No branches selected")).toBeVisible()
    await page.getByRole("radio", { name: "A masked branch" }).click()
    await page
      .getByRole("textbox", { name: "Columns of orders-db to mask" })
      .fill("users.email\nusers.phone, users.email")
    await expect(page.getByText("A branch of orders-db")).toBeVisible()
    await page
      .getByRole("textbox", { name: "Columns of orders-db to mask" })
      .scrollIntoViewIfNeeded()
    await testInfo.attach("settings-preview-branches", {
      body: await page.screenshot({ path: testInfo.outputPath("settings-preview-branches.png") }),
      contentType: "image/png",
    })
    await saveSettings(page)
    expect((await saved).postDataJSON()).toEqual({
      mode: "masked",
      maskedColumns: ["users.email", "users.phone"],
    })
  })

  test("a preview database edit cannot silently replace a new masking policy", async ({ page }) => {
    await mockLinkedDatabase(page)
    await page.route("**/api/v1/backups/", (route) => json(route, []))
    const sent: unknown[] = []
    await page.route("**/api/v1/deploy/7/environments/12/database-links/9/previews", (route) => {
      sent.push(route.request().postDataJSON())
      return json(route, sent.at(-1))
    })
    await page.goto("/deploy/7/settings/databases")
    const form = page.getByRole("form", { name: "Database branches for previews" })
    await form.getByRole("radio", { name: "A branch", exact: true }).click()
    const answer = await changeRead(page, "/deploy/7/environments/12/database-links", (links) => {
      links[0].previews = { connectionId: 9, mode: "masked", maskedColumns: ["users.email"] }
    })
    answer()
    await saveSettings(page)
    await expect(form.getByRole("alert")).toContainText("Somebody changed it")
    await expect(saveBar(page)).toContainText("1 unsaved change")
    expect(sent).toEqual([])
    await saveBar(page).getByRole("button", { name: "Discard" }).click()
    await expect(form.getByRole("textbox", { name: "Columns of orders-db to mask" })).toHaveValue(
      "users.email",
    )
  })

  test("the variable that carries a database is named, and removal takes it with the link", async ({
    page,
  }) => {
    await mockLinkedDatabase(page)
    await page.route("**/api/v1/backups/", (route) => json(route, []))
    await page.route("**/api/v1/deploy/7/environments/12/variables/**", async (route) => {
      if (route.request().method() !== "DELETE") return route.fallback()
      await json(route, { desiredRevision: 4 })
    })
    const configPuts: Record<string, unknown>[] = []
    const variableDeletes: string[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        configPuts.push(request.postDataJSON())
      }
      if (request.method() === "DELETE" && request.url().includes("/variables/")) {
        variableDeletes.push(request.url())
      }
    })
    await page.goto("/deploy/7/settings/databases")

    // The variable that carries it is the row's own link into Variables.
    await expect(
      page
        .getByRole("list", { name: "Linked databases" })
        .getByRole("link", { name: "DATABASE_URL", exact: true }),
    ).toHaveAttribute("href", "/deploy/7/settings/variables")

    await page.getByRole("button", { name: "Actions for orders-db" }).click()
    await page.getByRole("menuitem", { name: "Remove database" }).click()

    // Runtime activation attaches a database by reading the variable, so a
    // removal that left the variable behind reattached it on the next deploy.
    await expect(page.getByText("DATABASE_URL carries this database")).toBeVisible()
    await page.setViewportSize({ width: 320, height: 770 })
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"))
    const remove = page.getByRole("button", { name: "Remove the link and its variables" })
    await remove.scrollIntoViewIfNeeded()
    await expect(remove).toBeInViewport({ ratio: 1 })
    expect(await remove.evaluate((button) => button.scrollWidth <= button.clientWidth)).toBe(true)
    await remove.click()

    await expect.poll(() => variableDeletes.length).toBe(1)
    expect(variableDeletes[0]).toContain("/variables/DATABASE_URL")
    await expect.poll(() => configPuts.length).toBe(1)
    expect(configPuts[0].dependencies).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "database" })]),
    )
    // The delete advanced the environment's desired revision, so the write
    // after it has to send the one the delete handed back or be refused.
    expect(configPuts[0].revision).toBe(4)
  })

  test("a job that takes no dump of a linked database says so, and can be given one", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockLinkedDatabase(page, {
      dependencies: [
        {
          kind: "database",
          ownership: "linked",
          resourceKind: "database_connection",
          resourceId: "9",
          config: {},
        },
        {
          kind: "backup",
          ownership: "linked",
          resourceKind: "backup_job",
          resourceId: "4",
          config: { requiredBeforeDeploy: true, maxAgeSeconds: 86400 },
        },
      ],
    })
    let dumps: number[] = []
    const snapshot = () =>
      backupJob({
        id: 4,
        name: "Nightly snapshot",
        databaseDumps: dumps,
        lastRun: { id: 201, status: "success", startedAt: now },
        nextRun: new Date(Date.now() + 3600_000).toISOString(),
      })
    await page.route("**/api/v1/backups/", (route) => json(route, [snapshot()]))
    const dumpAdds: Record<string, unknown>[] = []
    await page.route("**/api/v1/backups/4/database-dumps", async (route) => {
      if (route.request().method() !== "POST") return route.fallback()
      const body = route.request().postDataJSON() as Record<string, unknown>
      dumpAdds.push(body)
      dumps = [...dumps, Number(body.connectionId)]
      await json(route, snapshot())
    })
    await page.goto("/deploy/7/settings/databases")

    await expect(page.getByText("Nightly snapshot takes no native dump of orders-db")).toBeVisible()
    const job = page.getByRole("listitem").filter({
      has: page.getByRole("link", { name: "Open the backup job Nightly snapshot" }),
    })
    await expect(job.getByText(/^next /)).toHaveCount(1)
    await expect(job.getByText(/^backed up /)).toBeVisible()
    await expect(job.getByText("Observed", { exact: true })).toBeVisible()
    await expect(page.getByRole("switch", { name: "Require restore evidence" })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

    await page.getByRole("button", { name: "Add the dump to Nightly snapshot" }).click()
    await expect(page.getByText("Nightly snapshot now dumps this database")).toBeVisible()
    await expect.poll(() => dumpAdds.length).toBe(1)
    // A stale job poll cannot send retention, sources, recovery or keys.
    expect(dumpAdds[0]).toEqual({ connectionId: 9 })

    await expect(page.getByText("Nightly snapshot takes no native dump of orders-db")).toHaveCount(
      0,
    )
  })

  test("a binding that could not be repaired reports the reason reconciliation recorded", async ({
    page,
  }) => {
    await mockLinkedDatabase(page, {
      status: "unavailable",
      detail: "the saved database port belongs to a different container; reconnect it explicitly",
    })
    await page.route("**/api/v1/backups/", (route) => json(route, []))
    await page.goto("/deploy/7/settings/databases")

    await expect(page.getByText("orders-db needs reconnection")).toBeVisible()
    await expect(
      page.getByText("the saved database port belongs to a different container"),
    ).toBeVisible()
    await expect(
      page
        .getByRole("list", { name: "Linked databases" })
        .getByText("Needs reconnection", { exact: true }),
    ).toBeVisible()
  })

  test("a linked database with no variable carrying it is called out", async ({ page }) => {
    await mockLinkedDatabase(page, { variables: [] })
    await page.route("**/api/v1/backups/", (route) => json(route, []))
    // No observed binding either: nothing is holding this database's address.
    await page.route("**/api/v1/deploy/7/environments/12/database-links", (route) =>
      json(route, []),
    )
    await page.goto("/deploy/7/settings/databases")

    // Said once, on the row it is about, rather than again in the head.
    await expect(page.getByText("No variable carries this database")).toBeVisible()
    await expect(page.getByText("No variable carries a linked database.")).toHaveCount(0)
  })

  test("a database bound by a literal address is not reported as uncarried", async ({ page }) => {
    // An install from before typed references stores the URL itself, so the
    // reference this page reads is absent while the database is plainly bound.
    // Calling that "no variable carries it" would be a false alarm — and the
    // page must not overclaim either: a binding outlives the variable that
    // made it, so it reports what it observed, not a variable it cannot see.
    await mockLinkedDatabase(page, { variables: [] })
    await page.route("**/api/v1/backups/", (route) => json(route, []))
    await page.goto("/deploy/7/settings/databases")

    await expect(page.getByText("No variable carries this database")).toHaveCount(0)
    await expect(page.getByText(/no variable names it/)).toBeVisible()

    await page.getByRole("button", { name: "Actions for orders-db" }).click()
    await page.getByRole("menuitem", { name: "Remove database" }).click()
    await expect(page.getByText("This page finds no variable referencing orders-db")).toBeVisible()
  })
})

test.describe("Preview database choices on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 770 } })

  test("the masked branch choice keeps its press area after scrolling", async ({ page }) => {
    await mockLinkedDatabase(page)
    await page.route("**/api/v1/backups/", (route) => json(route, []))
    await page.goto("/deploy/7/settings/databases")
    const masked = page.getByRole("radio", { name: "A masked branch" })
    const group = page.locator("[data-slot=toggle-group]").filter({ has: masked })
    await expect(group).toHaveCSS("height", "40px")
    await masked.scrollIntoViewIfNeeded()
    await expectPressBox(masked)
    await masked.tap()
    await expect(masked).toBeChecked()
    await expect(page.getByRole("textbox", { name: "Columns of orders-db to mask" })).toBeVisible()
  })
})

test.describe("Databases & backups field errors", () => {
  test("a dependency refusal is shown on its own row, not just as a toast", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/backups/", (route) =>
      json(route, [backupJob({ id: 4, name: "Nightly snapshot" })]),
    )
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback()
      await route.fulfill({
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "invalid_plan",
            message: "maximum age must be positive",
            field: "dependencies[0]",
          },
        }),
      })
    })
    await page.goto("/deploy/7/settings/databases")
    await page.getByRole("spinbutton", { name: "Maximum age" }).fill("0")
    await saveSettings(page)
    await expect(page.getByText("maximum age must be positive", { exact: true })).toBeVisible()
    await expect(page.getByText("Could not save dependencies")).toHaveCount(0)
  })
})

test.describe("Automation", () => {
  test("creating a webhook shows its one-time secret, then it can be toggled and removed", async ({
    page,
  }) => {
    await mockProject(page)
    let triggers: Record<string, unknown>[] = []
    await page.route("**/api/v1/deploy/7/environments/12/triggers**", async (route) => {
      const request = route.request()
      const method = request.method()
      const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, "")
      if (path === "/deploy/7/environments/12/triggers" && method === "GET") {
        return json(route, triggers)
      }
      if (path === "/deploy/7/environments/12/triggers" && method === "POST") {
        const input = request.postDataJSON() as Record<string, unknown>
        const trigger = {
          id: 31,
          environmentId: 12,
          projectId: 7,
          hookId: "provider-hook",
          lastStatus: "",
          ...input,
        }
        triggers = [trigger]
        return json(route, { trigger, secret: "one-time-provider-secret" })
      }
      const match = path.match(/^\/deploy\/7\/environments\/12\/triggers\/(\d+)$/)
      if (match && method === "PUT") {
        const input = request.postDataJSON() as Record<string, unknown>
        triggers = triggers.map((item) =>
          String(item.id) === match[1] ? { ...item, ...input } : item,
        )
        return json(route, triggers[0])
      }
      if (match && method === "DELETE") {
        triggers = []
        return route.fulfill({ status: 204 })
      }
      return route.fallback()
    })
    await page.goto("/deploy/7/settings/automation")

    await expect(page.getByRole("heading", { name: "Webhooks", exact: true })).toBeVisible()
    // With none yet, the section offers the senders themselves; the line
    // above already says what deploys it, so the head does not say it again.
    await expect(page.getByText(/already deploy it — a webhook adds another sender/)).toHaveCount(0)
    // The section's own button opens the sheet; no picture draws a ring for it.
    await page.getByRole("button", { name: "Add webhook", exact: true }).first().click()
    const sheet = page.getByRole("dialog", { name: "Add webhook" })
    // The sender is picked by its card; GitHub is the one chosen to start.
    await expect(
      sheet.getByRole("group", { name: "Provider" }).getByRole("button", { name: /^GitHub/ }),
    ).toHaveAttribute("aria-pressed", "true")
    await sheet.getByRole("textbox", { name: "Name" }).fill("Deploy hook")
    await sheet.getByRole("textbox", { name: "Repository" }).fill("operator/storefront")
    await sheet.getByRole("textbox", { name: "Branch" }).fill("main")
    await sheet.getByRole("button", { name: "Add webhook" }).click()

    await expect(page.getByText("Webhook created", { exact: true })).toBeVisible()
    await expect(page.getByText("Copy this secret now")).toBeVisible()
    // Absolute — an operator pastes this straight into GitHub, which has no
    // notion of the dashboard's own origin.
    await expect(
      page.getByText(`${new URL(page.url()).origin}/api/v1/hooks/providers/github/provider-hook`),
    ).toBeVisible()
    await expect(page.getByText("one-time-provider-secret")).toBeVisible()
    await page.keyboard.press("Escape")
    await sheet.getByRole("button", { name: "Go back" }).click()
    await expect(page.getByText("one-time-provider-secret")).toBeVisible()
    // The sheet became its own result: where on GitHub the two values go.
    await expect(
      sheet.getByText("Open the repository's Settings → Webhooks → Add webhook."),
    ).toBeVisible()
    await sheet.getByRole("button", { name: "Done", exact: true }).click()
    await expect(page.getByText("Copy this secret now")).toHaveCount(0)

    await expect(page.getByText("Deploy hook", { exact: true })).toBeVisible()
    await expect(page.getByText("Enabled", { exact: true })).toBeVisible()
    await page.getByRole("button", { name: "Disable", exact: true }).click()
    await expect(page.getByText("Webhook disabled", { exact: true })).toBeVisible()
    await expect(page.getByText("Disabled", { exact: true })).toBeVisible()

    await page.getByRole("button", { name: "Actions for Deploy hook" }).click()
    await page.getByRole("menuitem", { name: "Remove" }).click()
    await page.getByRole("dialog").getByRole("button", { name: "Remove webhook" }).click()
    await expect(page.getByText("Deploy hook", { exact: true })).toHaveCount(0)
  })

  test("a phone keeps the schedule draft while searching time zones", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockProject(page)
    await page.goto("/deploy/7/settings/automation")
    await page.getByRole("button", { name: "Add schedule", exact: true }).first().click()
    const sheet = page.getByRole("dialog", { name: "Add schedule" })
    const name = sheet.getByRole("textbox", { name: "Name" })
    await name.fill("Evening report")
    const zone = sheet.getByRole("combobox", { name: "Timezone" })
    const before = await zone.textContent()
    await zone.click()
    const picker = page.getByRole("dialog", { name: "Time zone" })
    await expectPhoneScreen(picker, "task", 390, 844)
    const search = picker.getByPlaceholder("Search zones…")
    await expect(search).toBeFocused()
    await search.fill("Tokyo")
    await expect(picker.getByRole("option", { name: /Asia\/Tokyo/ })).toBeVisible()
    const close = await expectPhoneBack(picker, "Close")
    await close.click()
    await expect(zone).toBeFocused()
    expect(await zone.textContent()).toBe(before)

    await zone.press("Enter")
    await search.fill("Paris")
    await expect(picker.getByRole("option", { name: /Europe\/Paris/ })).toBeVisible()
    await search.press("Enter")
    await expect(zone).toBeFocused()
    await expect(zone).toContainText("Europe/Paris")
    await expect(name).toHaveValue("Evening report")
  })

  test("creating a schedule with a backup action can be viewed, paused and removed", async ({
    page,
  }) => {
    await mockProject(page)
    await page.route("**/api/v1/backups/", (route) =>
      json(route, [backupJob({ id: 4, name: "Nightly snapshot" })]),
    )
    let schedules: Record<string, unknown>[] = []
    await page.route("**/api/v1/deploy/7/environments/12/schedules**", async (route) => {
      const request = route.request()
      const method = request.method()
      const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, "")
      if (path === "/deploy/7/environments/12/schedules" && method === "GET") {
        return json(route, schedules)
      }
      if (path === "/deploy/7/environments/12/schedules" && method === "POST") {
        const input = request.postDataJSON() as Record<string, unknown>
        const schedule = {
          id: 41,
          environmentId: 12,
          nextRunAt: "2026-09-08T03:00:00Z",
          ...input,
        }
        schedules = [schedule]
        return json(route, schedule)
      }
      if (path === "/deploy/7/environments/12/schedules/41/runs" && method === "GET") {
        return json(route, { runs: [{ ...run, id: 91, runNumber: 4, state: "succeeded" }] })
      }
      const match = path.match(/^\/deploy\/7\/environments\/12\/schedules\/(\d+)$/)
      if (match && method === "PUT") {
        const input = request.postDataJSON() as Record<string, unknown>
        schedules = schedules.map((item) =>
          String(item.id) === match[1] ? { ...item, ...input } : item,
        )
        return json(route, schedules[0])
      }
      if (match && method === "DELETE") {
        schedules = []
        return route.fulfill({ status: 204 })
      }
      return route.fallback()
    })
    await page.goto("/deploy/7/settings/automation")

    // The section's own button opens the sheet; no picture draws a ring for it.
    await page.getByRole("button", { name: "Add schedule", exact: true }).first().click()
    const sheet = page.getByRole("dialog", { name: "Add schedule" })
    await sheet.getByRole("textbox", { name: "Name" }).fill("Nightly backup")
    // When it fires is built from words, not typed as cron fields.
    await expect(sheet.getByRole("combobox", { name: "Repeats" })).toHaveText(/Every day/)
    await sheet
      .getByRole("group", { name: "Action" })
      .getByRole("button", { name: /^Backup/ })
      .click()
    await sheet.getByRole("combobox", { name: "Backup job" }).click()
    await page.getByRole("option", { name: "Nightly snapshot", exact: true }).click()
    await sheet.getByRole("button", { name: "Add schedule" }).click()

    await expect(page.getByText("Schedule created", { exact: true })).toBeVisible()
    // An untouched builder still posts the nightly expression, with the job.
    expect(schedules[0]).toMatchObject({
      expression: "0 3 * * *",
      steps: [{ action: "backup", config: { jobId: 4 } }],
    })
    await expect(page.getByText("Nightly backup", { exact: true })).toBeVisible()
    const scheduleList = page.getByRole("list", { name: "Schedules" })
    await expect(scheduleList.getByText(/^Every day at 03:00 · /)).toBeVisible()
    await expect(page.getByText("Enabled", { exact: true }).first()).toBeVisible()

    await page.getByRole("button", { name: "Runs", exact: true }).click()
    const runsSheet = page.getByRole("dialog", { name: "Nightly backup · history" })
    await expect(runsSheet).toBeVisible()
    await expect(runsSheet.getByRole("heading", { name: "Nightly backup · history" })).toBeFocused()
    await expect(runsSheet.getByText("#4 Deploy", { exact: true })).toBeVisible()
    await page.keyboard.press("Escape")

    await page.getByRole("button", { name: "Pause", exact: true }).click()
    await expect(page.getByText("Schedule paused", { exact: true })).toBeVisible()
    await expect(page.getByText("Paused", { exact: true })).toBeVisible()

    await page.getByRole("button", { name: "Actions for Nightly backup" }).click()
    await page.getByRole("menuitem", { name: "Remove" }).click()
    await page.getByRole("dialog").getByRole("button", { name: "Remove schedule" }).click()
    await expect(page.getByText("Nightly backup", { exact: true })).toHaveCount(0)
  })

  test("an approval can be reviewed and approved, opening its variables sheet", async ({
    page,
  }) => {
    await mockProject(page)
    const approval = {
      id: 9,
      triggerId: 31,
      providerRef: "43",
      revision: "deadbeefcafefeed0000",
      repository: "operator/storefront",
      headRepository: "operator/storefront",
      author: "octocat",
      state: "pending",
      configured: false,
      updatedAt: now,
    }
    await page.route("**/api/v1/deploy/7/previews/approvals", (route) =>
      route.request().method() === "GET" ? json(route, [approval]) : route.fallback(),
    )
    await page.route("**/api/v1/deploy/7/previews/approvals/9/approve", (route) =>
      json(route, {
        preview: {
          id: 60,
          triggerId: 31,
          providerRef: "43",
          environmentId: 53,
          environmentSlug: "pr-43",
          state: "open",
          updatedAt: now,
        },
      }),
    )
    await page.goto("/deploy/7/settings/automation")

    await expect(page.getByText("PR 43", { exact: false }).first()).toBeVisible()
    await expect(page.getByText("Awaiting approval")).toBeVisible()
    await page.getByRole("button", { name: "Review revision" }).click()
    const dialog = page.getByRole("dialog", { name: "Approve PR 43" })
    await expect(dialog).toContainText("octocat")
    await expect(dialog).toContainText("deadbeefcafefeed0000")
    await dialog.getByRole("button", { name: "Approve and configure" }).click()

    await expect(page.getByRole("dialog", { name: "Preview 43 variables" })).toBeVisible()
  })

  test("preview isolation blocks deploy with the exact sentences, and an open preview deploys", async ({
    page,
  }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/previews", (route) =>
      json(route, [
        {
          id: 51,
          triggerId: 31,
          providerRef: "42",
          environmentId: 52,
          environmentSlug: "pr-42",
          state: "open",
          updatedAt: now,
        },
        {
          id: 52,
          triggerId: 31,
          providerRef: "40",
          environmentId: 54,
          environmentSlug: "pr-40",
          state: "open",
          updatedAt: now,
          isolationStatus: "pending",
        },
        {
          id: 53,
          triggerId: 31,
          providerRef: "39",
          environmentId: 55,
          environmentSlug: "pr-39",
          state: "open",
          updatedAt: now,
          isolationStatus: "quarantined",
        },
      ]),
    )
    let deployed = 0
    await page.route("**/api/v1/deploy/7/environments/52/runs", (route) => {
      deployed++
      return json(route, { ...run, id: 92, operation: "deploy", state: "queued" })
    })
    await page.goto("/deploy/7/settings/automation")

    await expect(page.getByText("This older preview may share production resources")).toBeVisible()
    await expect(
      page.getByText("The previous runtime is stopped and stored data is retained"),
    ).toBeVisible()
    await expect(page.getByText("Isolation incomplete", { exact: true })).toBeVisible()
    await expect(page.getByText("Stopped for isolation", { exact: true })).toBeVisible()

    const openRow = page.getByRole("listitem").filter({ hasText: "pr-42" })
    // A preview blocked for isolation cannot be deployed from its card.
    await expect(
      page.getByRole("listitem").filter({ hasText: "pr-40" }).getByRole("button", {
        name: "Deploy preview",
      }),
    ).toBeDisabled()
    await openRow.getByRole("button", { name: "Deploy preview" }).click()
    await expect(page.getByText("Preview deployment queued", { exact: true })).toBeVisible()
    expect(deployed).toBe(1)

    await expect(page.getByRole("link", { name: "Notification channels" })).toHaveAttribute(
      "href",
      "/deploy/notifications",
    )
  })

  test("a preview fills its page and leads back to Automation on desktop and phone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/previews", (route) =>
      json(route, [
        {
          id: 51,
          triggerId: 31,
          providerRef: "42",
          environmentId: 52,
          environmentSlug: "pr-42",
          state: "open",
          title: "Add the invoice export",
          author: "octocat",
          revision: "deadbeefcafefeed0000",
          variablesCopiedRevision: "deadbeefcafefeed0000",
          address: {
            kind: "tailnet",
            url: "https://jd-host.tail1234.ts.net:21000",
            port: 21000,
            published: true,
          },
          updatedAt: now,
        },
        {
          id: 52,
          triggerId: 31,
          providerRef: "40",
          environmentId: 54,
          environmentSlug: "pr-40",
          state: "open",
          updatedAt: now,
          isolationStatus: "pending",
        },
      ]),
    )
    await page.goto("/deploy/7/settings/automation")
    // The card is a link to the preview's page, where it was a sheet's opener.
    await page.getByRole("link", { name: "Open pr-42" }).click()
    await expect(page).toHaveURL(/\/deploy\/7\/settings\/automation\/previews\/51$/)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    const about = page.getByRole("region", { name: "About pr-42" })
    await expect(about).toContainText("Pull request #42 · Add the invoice export")
    await expect(about).toContainText("deadbeefcafe")
    await expect(page.locator('a[href="/deploy/7/settings/automation#previews"]')).toBeVisible()

    const rail = page.getByRole("navigation", { name: "Preview environments" })
    await expect(rail).toHaveCount(0)
    await expect(page.getByRole("button", { name: /^(Previous|Next) preview$/ })).toHaveCount(0)
    await page.getByRole("button", { name: "Preview shortcuts" }).click()
    const help = page.getByRole("dialog", { name: "Preview shortcuts" })
    await expect(help).toBeVisible()
    await expect(help).not.toContainText("Move between items")
    await page.keyboard.press("Escape")
    await expect(help).toBeHidden()
    await page.keyboard.press("Alt+ArrowDown")
    await expect(page).toHaveURL(/\/previews\/51$/)
    await page.locator('a[href="/deploy/7/settings/automation#previews"]').click()
    await page.getByRole("link", { name: "Open pr-40" }).click()
    await expect(page).toHaveURL(/\/previews\/52$/)
    await expect(page.getByText("Deployments are blocked", { exact: true })).toBeVisible()

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/deploy/7/settings/automation/previews/51")
    await expect(about).toContainText("Pull request #42 · Add the invoice export")
    await expect(about).toContainText("deadbeefcafe")
    await expect(about.getByText("tailnet", { exact: true })).toBeVisible()
    await expect(about.getByText("production variables", { exact: true })).toBeVisible()
    await expect(rail).toBeHidden()
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true)
    await expect(page.getByRole("button", { name: /^(Previous|Next) preview$/ })).toHaveCount(0)

    await page.locator('a[href="/deploy/7/settings/automation#previews"]').click()
    await expect(page.getByRole("link", { name: "Open pr-42" })).toBeVisible()

    await page.goto("/deploy/7/settings/automation/previews/999")
    await expect(page.getByText("No such preview")).toBeVisible()
  })

  test("a webhook's deliveries can be reviewed and its secret rotated", async ({ page }) => {
    await mockProject(page)
    const trigger = {
      id: 31,
      projectId: 7,
      environmentId: 12,
      name: "Deploy hook",
      kind: "github",
      provider: "github",
      config: { repository: "operator/storefront", ref: "main" },
      hookId: "provider-hook",
      enabled: true,
      lastStatus: "accepted",
    }
    let rotated = 0
    await page.route("**/api/v1/deploy/7/environments/12/triggers**", async (route) => {
      const request = route.request()
      const method = request.method()
      const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, "")
      if (path === "/deploy/7/environments/12/triggers" && method === "GET") {
        return json(route, [trigger])
      }
      if (path === "/deploy/7/environments/12/triggers/31/deliveries" && method === "GET") {
        return json(route, [
          {
            deliveryId: "d1",
            event: "push",
            ref: "refs/heads/main",
            decision: "accepted",
            runId: 84,
            receivedAt: now,
          },
          {
            deliveryId: "d2",
            event: "push",
            ref: "refs/heads/chore",
            decision: "suppressed",
            reason: "no watched path changed",
            receivedAt: now,
          },
          {
            deliveryId: "d3",
            event: "pull_request",
            decision: "rejected",
            reason: "preview approval required",
            receivedAt: now,
          },
        ])
      }
      if (path === "/deploy/7/environments/12/triggers/31/rotate-secret" && method === "POST") {
        rotated++
        return json(route, { secret: "rotated-webhook-secret" })
      }
      return route.fallback()
    })
    await page.goto("/deploy/7/settings/automation")

    await expect(page.getByText("Deploy hook", { exact: true })).toBeVisible()
    await page.getByRole("button", { name: "Actions for Deploy hook" }).click()
    await page.getByRole("menuitem", { name: "Deliveries" }).click()

    await expect(page.getByRole("heading", { name: "Deploy hook · history" })).toBeFocused()
    const sheet = page.getByRole("dialog")
    await expect(sheet.getByText("Accepted", { exact: true })).toBeVisible()
    await expect(sheet.getByText("Ignored", { exact: true })).toBeVisible()
    await expect(sheet.getByText("Refused", { exact: true })).toBeVisible()
    await expect(sheet.getByText(/no watched path changed/)).toBeVisible()
    await expect(sheet.getByRole("link", { name: "View run" })).toHaveAttribute(
      "href",
      "/deploy/7/runs/84",
    )
    // Counted by what was decided, and narrowed to one decision by its chip.
    await sheet.getByRole("button", { name: /^Refused/ }).click()
    await expect(sheet.getByText(/preview approval required/)).toBeVisible()
    await expect(sheet.getByText(/no watched path changed/)).toHaveCount(0)
    await page.keyboard.press("Escape")

    await page.getByRole("button", { name: "Actions for Deploy hook" }).click()
    await page.getByRole("menuitem", { name: "Rotate secret" }).click()
    await page.getByRole("dialog").getByRole("button", { name: "Rotate secret" }).click()
    await expect(page.getByText("Copy the new secret for Deploy hook now")).toBeVisible()
    await expect(page.getByText("rotated-webhook-secret", { exact: true })).toBeVisible()
    const result = page.getByRole("dialog", { name: "New secret for Deploy hook" })
    await checkCredentialResult(result, "secret", "rotated-webhook-secret")
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(result.getByRole("button", { name: "Copy secret" })).toBeInViewport({ ratio: 1 })
    await result.getByRole("button", { name: "I have saved it" }).click()
    await expect(page.getByText("rotated-webhook-secret", { exact: true })).toHaveCount(0)
    await expect
      .poll(() =>
        page
          .getByRole("button", { name: "Actions for Deploy hook" })
          .or(page.locator("#webhooks h2"))
          .evaluateAll((els) => els.some((el) => el === document.activeElement)),
      )
      .toBe(true)
    expect(rotated).toBe(1)
  })

  test("a pending approval can be rejected instead of reviewed", async ({ page }) => {
    await mockProject(page)
    const approval = {
      id: 9,
      triggerId: 31,
      providerRef: "43",
      revision: "deadbeefcafefeed0000",
      repository: "operator/storefront",
      headRepository: "operator/storefront",
      author: "octocat",
      state: "pending",
      configured: false,
      updatedAt: now,
    }
    let rejectBody: Record<string, unknown> | undefined
    await page.route("**/api/v1/deploy/7/previews/approvals", (route) =>
      route.request().method() === "GET" ? json(route, [approval]) : route.fallback(),
    )
    await page.route("**/api/v1/deploy/7/previews/approvals/9/reject", (route) => {
      rejectBody = route.request().postDataJSON()
      approval.state = "rejected"
      return json(route, { ...approval })
    })
    await page.goto("/deploy/7/settings/automation")

    await expect(page.getByText("Awaiting approval")).toBeVisible()
    await page.getByRole("button", { name: "Reject", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "Reject PR 43" })
    await dialog.getByRole("button", { name: "Reject", exact: true }).click()

    await expect(page.getByText("Rejected", { exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Review revision" })).toHaveCount(0)
    expect(rejectBody).toEqual({ revision: "deadbeefcafefeed0000" })
  })

  test("the page opens on what deploys it in words, with no picture", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/environments/12/triggers**", (route) =>
      route.request().method() === "GET"
        ? json(route, [
            {
              id: 31,
              projectId: 7,
              environmentId: 12,
              name: "GitHub webhook",
              kind: "github",
              provider: "github",
              config: { repository: "JustDashboard/frontend", ref: "main", delivery: "app" },
              hookId: "provider-hook",
              enabled: true,
              lastStatus: "",
            },
          ])
        : route.fallback(),
    )
    await page.goto("/deploy/7/settings/automation")

    // The branch the project watches is the one fact the sections under it do
    // not say; the webhook is named once, by its own card.
    const head = page.locator("[data-slot=setting]", {
      has: page.getByRole("heading", { name: "What deploys it", exact: true }),
    })
    await expect(head).toContainText("Each push to main, read every 5 s")
    await expect(page.getByRole("list", { name: "What deploys this project" })).toHaveCount(0)
    await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
    await expect(page.getByText("JustDashboard/frontend", { exact: false }).first()).toBeVisible()
  })

  test("legacy compose projects show only the legacy hook", async ({ page }) => {
    await mockProject(page, { normalized: false })
    await page.goto("/deploy/7/settings/automation")

    await expect(
      page.getByRole("heading", { name: "Legacy deployment hook", exact: true }),
    ).toBeVisible()
    await expect(page.getByText(project.hookUrl, { exact: true })).toBeVisible()
    await expect(page.getByText("Enabled", { exact: true })).toBeVisible()
    await expect(page.getByRole("heading", { name: "Webhooks", exact: true })).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "Schedules", exact: true })).toHaveCount(0)
  })
})

test.describe("Runtime", () => {
  test("a field-level refusal is shown beside the field it names, not only as a toast", async ({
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
            message: "runtime port must be between 1 and 65535",
            field: "runtime.internalPort",
          },
        }),
      })
    })
    await page.goto("/deploy/7/settings/runtime")

    const card = page.getByRole("form", { name: "Runtime" })
    const port = card.getByRole("spinbutton", { name: "Application port" })
    await port.fill("99999")
    await saveSettings(page)

    await expect(port).toHaveAttribute("aria-invalid", "true")
    await expect(
      page.getByText("runtime port must be between 1 and 65535", { exact: true }),
    ).toBeVisible()
    // The head of the section holding the field says the save was refused.
    await expect(card.getByText("Not saved", { exact: true })).toBeVisible()
    await expect(page.getByText("Could not save runtime settings")).toHaveCount(0)
  })
})

test.describe("One Save writes every edited form on the page", () => {
  // The page's bar saves its dirty forms one after another. The second write
  // has to carry the revision the first handed back and the first form's
  // part as it now is — sent with the copy on screen, it was refused, or it
  // undid the first.
  test("Build and its release tasks save together, neither undoing the other", async ({ page }) => {
    await mockProject(page)
    const puts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        puts.push(request.postDataJSON())
      }
    })
    await page.goto("/deploy/7/settings/build")

    const buildCard = page.getByRole("form", { name: "Build" })
    await buildCard.getByRole("textbox", { name: "Root directory" }).fill("apps/api")
    const tasks = page.getByRole("form", { name: "Release tasks" })
    await tasks.getByRole("button", { name: "Add release task", exact: true }).click()
    const sheet = page.getByRole("dialog")
    await sheet.getByLabel("Release task 1 name").fill("Migrate")
    await sheet.getByLabel("Release task 1 command").fill("./bin/migrate --force")
    await sheet.getByRole("button", { name: "Done", exact: true }).click()

    // The bar counts both and names where they are.
    await expect(saveBar(page).getByText(/Build and Release tasks/)).toBeVisible()
    await saveSettings(page)
    await expectSaved(page)
    await expect.poll(() => puts.length).toBe(2)

    const [first, second] = puts as { revision: number; build: Record<string, unknown> }[]
    expect(second.revision).toBe(first.revision + 1)
    expect(first.build.rootDirectory).toBe("apps/api")
    expect(second.build.rootDirectory).toBe("apps/api")
    expect(second.build.releaseTasks).toEqual([
      expect.objectContaining({ command: "./bin/migrate --force" }),
    ])
    await expect(saveBar(page)).toHaveCount(0)
  })

  test("Runtime and health checks save together on the latest revision", async ({ page }) => {
    await mockProject(page)
    const puts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        puts.push(request.postDataJSON())
      }
    })
    await page.goto("/deploy/7/settings/runtime")

    await page.getByRole("form", { name: "Runtime" }).getByLabel("Memory limit").fill("768")
    const checks = page.getByRole("form", { name: "Health checks" })
    await checks.getByRole("button", { name: "Add check", exact: true }).click()
    await page.getByRole("dialog").getByRole("button", { name: "Done", exact: true }).click()
    await saveSettings(page)
    await expectSaved(page)
    await expect.poll(() => puts.length).toBe(2)

    const [first, second] = puts as {
      revision: number
      runtime: Record<string, unknown>
      checks: unknown[]
    }[]
    expect(second.revision).toBe(first.revision + 1)
    expect(first.runtime.memoryMb).toBe(768)
    expect(second.runtime.memoryMb).toBe(768)
    expect(second.checks.length).toBe(first.checks.length + 1)
  })

  test("a list the server sorts keeps each edit in its row", async ({ page }) => {
    await mockProject(page, { normalized: true, showcase: true })
    const puts: { checks: { name: string; required: boolean }[] }[] = []
    const held = Promise.withResolvers<void>()
    await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback()
      const body = route.request().postDataJSON() as (typeof puts)[number]
      puts.push(body)
      if (puts.length === 1) await held.promise
      const checks = [...body.checks].sort((a, b) => (a.name < b.name ? -1 : 1))
      await route.fallback({ postData: { ...body, checks } })
    })
    await page.goto("/deploy/7/settings/runtime")
    const checks = page.getByRole("form", { name: "Health checks" })
    const sheet = page.getByRole("dialog")
    await checks.getByRole("button", { name: "Add check", exact: true }).click()
    await sheet.getByLabel(/^Health check \d name$/).fill("Aaa first")
    await sheet.getByRole("button", { name: "Done", exact: true }).click()
    await saveSettings(page)

    // While it is saved, another check's form is open, and stays open on that one.
    await checks.getByRole("button", { name: "Edit Answers on /health" }).click()
    await sheet.getByRole("switch", { name: "Required" }).click()
    held.resolve()
    // By its words: an open sheet hides the bar from a search by role.
    await expect(page.getByText("1 unsaved change")).toBeVisible()
    await expect(sheet.getByLabel(/^Health check \d name$/)).toHaveValue("Answers on /health")
    await expect(sheet.getByRole("switch", { name: "Required" })).not.toBeChecked()
    await sheet.getByRole("button", { name: "Done", exact: true }).click()
    await expect(checks.getByRole("button", { name: /^Edit / }).first()).toHaveAccessibleName(
      "Edit Aaa first",
    )
    await saveSettings(page)
    await expect.poll(() => puts.length).toBe(2)
    expect(puts[1].checks.map(({ name, required }) => [name, required])).toEqual([
      ["Aaa first", true],
      ["Answers on /health", false],
      ["Checkout page renders", false],
    ])
    await expectSaved(page)
  })

  test("Discard on the bar drops every form's edits", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/settings/runtime")
    const memory = page.getByRole("form", { name: "Runtime" }).getByLabel("Memory limit")
    const original = await memory.inputValue()
    await memory.fill("768")
    await page
      .getByRole("form", { name: "Health checks" })
      .getByRole("button", {
        name: "Add check",
        exact: true,
      })
      .click()
    await page.getByRole("dialog").getByRole("button", { name: "Done", exact: true }).click()
    await expect(
      saveBar(page).getByText("Runtime and Health checks", { exact: false }),
    ).toBeVisible()
    await saveBar(page).getByRole("button", { name: "Discard", exact: true }).click()
    await expect(saveBar(page)).toHaveCount(0)
    await expect(memory).toHaveValue(original)
  })
})

test.describe("Danger zone", () => {
  test("stop posts the stop operation for a live deployment", async ({ page }) => {
    const dashboard = await mockProject(page)
    await page.goto("/deploy/7/settings/danger")

    await expect(page.getByRole("heading", { name: "Stop the application" })).toBeVisible()
    await page.getByRole("button", { name: "Stop", exact: true }).click()
    // The header menu's own verb, so it asks before the containers go down.
    await page.getByRole("dialog").getByRole("button", { name: "Stop", exact: true }).click()
    await expect(page).toHaveURL(/\/deploy\/7\/runs\/\d+$/)
    expect(dashboard.actions()).toEqual(["stop"])
  })

  test("start replaces stop once the live release is stopped", async ({ page }) => {
    const dashboard = await mockProject(page)
    await page.route("**/api/v1/deploy/7?log=false", async (route) => {
      if (route.request().method() !== "GET") return route.fallback()
      await json(route, {
        project,
        running: false,
        deployment: { ...deployment, buildMethod: "recipe", activeRun: undefined, stopped: true },
      })
    })
    await page.goto("/deploy/7/settings/danger")

    const card = page
      .locator('[data-slot="setting"]')
      .filter({ has: page.getByRole("heading", { name: "Start the application" }) })
    await expect(card).toBeVisible()
    await card.getByRole("button", { name: "Start", exact: true }).click()
    await expect(page).toHaveURL(/\/deploy\/7\/runs\/\d+$/)
    expect(dashboard.actions()).toEqual(["start"])
  })

  test("archiving turns the archive row into a restore and opens resource removal", async ({
    page,
  }) => {
    await mockProject(page)
    let archived = 0
    await page.route("**/api/v1/deploy/7/archive", (route) => {
      archived++
      return json(route, { ...project, archivedAt: now })
    })
    await page.goto("/deploy/7/settings/danger")

    await expect(page.getByRole("heading", { name: "Archive this deployment" })).toBeVisible()
    // Removal and deletion share a prerequisite. Each keeps its own consequence.
    const held = page.getByRole("group", { name: "Archive the deployment first" })
    await expect(held.getByRole("heading", { name: "Remove managed resources" })).toBeVisible()
    await expect(held.getByRole("heading", { name: "Delete permanently" })).toBeVisible()
    await expect(page.getByText("Archive the deployment first")).toHaveCount(1)
    await expect(page.getByRole("button", { name: "Delete permanently" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Refresh" })).toHaveCount(0)

    await page.getByRole("button", { name: "Archive", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "Archive api-production" })
    await expect(dialog).toContainText("It leaves the active list")
    await dialog.getByRole("button", { name: "Archive deployment" }).click()

    expect(archived).toBe(1)
    await expect(page.getByRole("heading", { name: "Archive this deployment" })).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "Restore this deployment" })).toBeVisible()
    await expect(held).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "Remove managed resources" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Refresh" })).toBeVisible()
  })

  test("an archived project can remove a volume, then be deleted permanently", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7?log=false", async (route) => {
      if (route.request().method() !== "GET") return route.fallback()
      await json(route, {
        project: { ...project, archivedAt: now },
        running: false,
        deployment: { ...deployment, buildMethod: "recipe", activeRun: undefined },
      })
    })
    await page.route("**/api/v1/deploy/7/removal-plan", (route) =>
      json(route, {
        deploymentId: 7,
        archived: true,
        targets: [
          {
            id: "docker_volume:api-data",
            kind: "docker_volume",
            resourceId: "api-data",
            displayName: "api-data",
            owner: "docker",
            ownership: "managed",
            data: true,
            requiresAdmin: true,
            confirmationType: "ordinary",
          },
        ],
        digest: `sha256:${"9".repeat(64)}`,
        generatedAt: now,
      }),
    )
    let removeBody: Record<string, unknown> | undefined
    let removeConfirm: string | undefined
    await page.route("**/api/v1/deploy/7/remove-managed", async (route) => {
      removeBody = route.request().postDataJSON()
      removeConfirm = (await route.request().headerValue("x-confirm")) ?? undefined
      await json(route, { deploymentId: 7, removed: [], remaining: [] })
    })
    let purged = 0
    let purgeConfirm: string | undefined
    let purgeUrl = ""
    await page.route("**/api/v1/deploy/7/permanent**", (route) => {
      purged++
      purgeConfirm = route.request().headers()["x-confirm"]
      purgeUrl = route.request().url()
      return route.fulfill({ status: 204 })
    })
    await page.goto("/deploy/7/settings/danger")

    await expect(page.getByRole("heading", { name: "Archive this deployment" })).toHaveCount(0)
    // The plan is read on arrival: each target is marked where it holds data.
    await expect(page.getByText("api-data", { exact: true }).first()).toBeVisible()
    await expect(page.getByText(/type its name to remove/)).toHaveCount(0)
    await expect(page.getByText("holds data", { exact: true })).toBeVisible()
    await expect(page.getByText("removed by default, unless you choose to keep them")).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByText("Holds data ·", { exact: true })).toBeVisible()
    await expect(page.getByText("removed by default, unless you choose to keep them")).toBeVisible()

    await page.getByRole("button", { name: "Remove", exact: true }).click()
    const removeDialog = page.getByRole("dialog", { name: "Remove api-data" })
    await expect(
      removeDialog.getByText("It holds persistent data, which goes with it."),
    ).toBeVisible()
    await expect(removeDialog.getByPlaceholder("Type the phrase above")).toHaveCount(0)
    await removeDialog.getByRole("button", { name: "Remove managed resource" }).click()

    await expect.poll(() => removeBody).toBeDefined()
    expect(removeBody).toMatchObject({ targetIds: ["docker_volume:api-data"] })
    expect(removeConfirm).toBeUndefined()

    // The confirmation's own success toast sits bottom-right and can overlap
    // the next button while it is showing; waiting it out is the honest fix
    // rather than forcing a click an operator could not have made either.
    await page.locator("[data-sonner-toast]").first().waitFor({ state: "detached", timeout: 15000 })
    await page.getByRole("button", { name: "Delete permanently", exact: true }).first().click()
    const purgeDialog = page.getByRole("dialog", { name: /Delete .* permanently/ })
    // Rare and unrecoverable, so the deployment's name is typed first.
    await expect(purgeDialog.getByRole("button", { name: "Delete permanently" })).toBeDisabled()
    await purgeDialog.getByRole("textbox").fill(project.name)
    // Unticked, the routes stay and the request does not ask for them.
    const routes = purgeDialog.getByRole("checkbox", { name: "Remove its routes too" })
    await expect(routes).toBeChecked()
    await routes.click()
    await purgeDialog.getByRole("button", { name: "Delete permanently" }).click()
    await expect(page).toHaveURL(/\/deploy\?view=archived$/)
    expect(purged).toBe(1)
    expect(purgeConfirm).toBe(encodeURIComponent(project.name))
    expect(new URL(purgeUrl).searchParams.has("routes")).toBe(false)
  })
})

test.describe("Screenshots", () => {
  const screens: { name: string; path: string }[] = [
    { name: "domains", path: "/deploy/7/settings/domains" },
    { name: "storage", path: "/deploy/7/settings/storage" },
    { name: "databases", path: "/deploy/7/settings/databases" },
    { name: "automation", path: "/deploy/7/settings/automation" },
    { name: "danger", path: "/deploy/7/settings/danger" },
  ]

  for (const screen of screens) {
    test(`${screen.name} at 1280 and 390`, async ({ page }, testInfo) => {
      await mockProject(page)
      await page.route("**/api/v1/backups/", (route) =>
        json(route, [backupJob({ id: 4, name: "Nightly snapshot" })]),
      )
      await page.route("**/api/v1/docker/volumes/", (route) => json(route, []))
      // The shell scrolls an inner div (`h-svh overflow-hidden` on the
      // outer), not the document, so a `fullPage` shot only ever captures one
      // viewport's worth: making the viewport itself tall enough is what
      // actually gets the whole page into the frame.
      await page.setViewportSize({ width: 1280, height: 2400 })
      await page.goto(screen.path)
      await page.waitForLoadState("networkidle")
      await page.screenshot({
        path: testInfo.outputPath(`${screen.name}-1280.png`),
        fullPage: true,
      })
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)

      await page.setViewportSize({ width: 390, height: 2600 })
      await stillFrame(page)
      await page.screenshot({
        path: testInfo.outputPath(`${screen.name}-390.png`),
        fullPage: true,
      })
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
    })
  }
})

test.describe("A domain row", () => {
  // Every name has a live route and certificate, so each line holds the most
  // it can: the state, the certificate and its days left, then the sign-in's
  // key or where a redirect goes.
  const served = (hostname: string) => ({
    ...healthyOperations.domains.domains[0],
    hostname,
    certificateName: hostname,
  })
  const names = [
    "api.example.test",
    "plain.example.test",
    "www.example.test",
    "team.example.test",
    "last.example.test",
  ]

  for (const width of [1440, 390]) {
    test(`is one height with a password on, a redirect set, or neither, at ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1200 })
      const fixture = await mockProject(page, {
        operations: {
          ...healthyOperations,
          domains: { ...healthyOperations.domains, domains: names.map(served) },
        },
      })
      ;(fixture.configuration() as { domains: unknown[] }).domains = [
        { hostname: "api.example.test", https: true, ownership: "managed" },
        { hostname: "plain.example.test", https: true, ownership: "managed" },
        {
          hostname: "www.example.test",
          https: true,
          ownership: "managed",
          redirectTo: "api.example.test",
        },
        {
          hostname: "team.example.test",
          https: true,
          ownership: "managed",
          protection: { username: "a-rather-long-user-name", hash: "fixture-sealed" },
        },
        // The last row has no hairline under it, so it is not one of those compared.
        { hostname: "last.example.test", https: true, ownership: "managed" },
      ]
      await page.goto("/deploy/7/settings/domains")
      const list = page.getByRole("list", { name: "Domains" })
      await expect(list.getByRole("listitem")).toHaveCount(5)
      await expect(
        page.getByRole("button", {
          name: "Password · a-rather-long-user-name on team.example.test",
        }),
      ).toBeVisible()
      await expect(
        page.getByRole("button", {
          name: "Sends visitors from www.example.test to api.example.test",
        }),
      ).toBeVisible()

      // The first row has no padding above it, so the three states are
      // compared from the second row on: neither, a redirect, a password.
      const rows = await list.getByRole("listitem").evaluateAll((items) =>
        items.map((item) => {
          const box = item.getBoundingClientRect()
          const at = (selector: string) => {
            const inner = item.querySelector(selector)!.getBoundingClientRect()
            return { top: inner.top - box.top, height: inner.height }
          }
          return {
            top: box.top,
            height: box.height,
            name: at("a[aria-label^='Open']"),
            owner: at("[role=combobox]"),
          }
        }),
      )
      const [first, plain, redirecting, guarded] = rows
      for (const row of [redirecting, guarded]) {
        expect(row.height).toBeCloseTo(plain.height, 0)
        // Position, not only height: the name, its line and the controls sit
        // where they sit in a plain row, and the rows step evenly down.
        expect(row.name.top).toBeCloseTo(plain.name.top, 0)
        expect(row.owner.top).toBeCloseTo(plain.owner.top, 0)
      }
      expect(plain.top - first.top).toBeCloseTo(first.height, 0)
      expect(redirecting.top - plain.top).toBeCloseTo(plain.height, 0)
      expect(guarded.top - redirecting.top).toBeCloseTo(plain.height, 0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    })

    test(`says a certificate that wants attention whole, ahead of a redirect's target, at ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1200 })
      const fixture = await mockProject(page, {
        operations: {
          ...healthyOperations,
          domains: {
            ...healthyOperations.domains,
            domains: [
              served("api.example.test"),
              { ...served("www.example.test"), certificate: "expired", certificateDaysLeft: 0 },
              served("last.example.test"),
            ],
          },
        },
      })
      ;(fixture.configuration() as { domains: unknown[] }).domains = [
        { hostname: "api.example.test", https: true, ownership: "managed" },
        // The most a line holds: a sign-in, a redirect and a certificate past its day.
        {
          hostname: "www.example.test",
          https: true,
          ownership: "managed",
          redirectTo: "api.example.test",
          protection: { username: "ops", hash: "fixture-sealed" },
        },
        { hostname: "last.example.test", https: true, ownership: "managed" },
      ]
      await page.goto("/deploy/7/settings/domains")
      const rows = page.getByRole("list", { name: "Domains" }).getByRole("listitem")
      await expect(rows).toHaveCount(3)
      const row = rows.nth(1)
      const expired = row.getByText("Certificate expired", { exact: true })
      const sends = row.getByRole("button", {
        name: "Sends visitors from www.example.test to api.example.test",
      })
      await expect(expired).toBeVisible()
      // The line cuts what does not fit at its end, so a danger is not left
      // there: it is inside the line whole, and nothing else is on its line.
      const cut = await expired.evaluate((word) => {
        let line = word.parentElement!
        while (getComputedStyle(line).overflowX !== "clip") line = line.parentElement!
        return word.getBoundingClientRect().right - line.getBoundingClientRect().right
      })
      expect(cut).toBeLessThanOrEqual(0.5)
      const [danger, target] = [(await expired.boundingBox())!, (await sends.boundingBox())!]
      expect(target.y + target.height).toBeLessThanOrEqual(danger.y)
      // And the row is still the height of the plain one before it.
      const [plain, full] = [(await rows.nth(0).boundingBox())!, (await row.boundingBox())!]
      // The first row has no padding above it; the rest of a row is the same.
      expect(full.height - plain.height).toBeCloseTo(12, 0)
    })
  }
})

test.describe("Password protection", () => {
  test("a domain can be put behind a password, keeps the hash on later saves, and can be opened again", async ({
    page,
  }) => {
    await mockProject(page)
    const puts: Record<string, unknown>[] = []
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/configuration")) {
        puts.push(request.postDataJSON())
      }
    })
    await page.goto("/deploy/7/settings/domains")
    await expect(page.getByRole("link", { name: "Open api.example.test" })).toBeVisible()
    const password = page.getByRole("button", { name: "Password on api.example.test" })
    const https = page.getByRole("button", { name: "HTTPS on api.example.test" })

    // Turning protection on asks for the two fields; the password leaves the
    // browser exactly once, as a password.
    await password.click()
    await page.getByLabel("User name").fill("team")
    await page.locator("#domain-password-0").fill("correct horse battery")
    await saveSettings(page)
    await expectSaved(page)
    await expect.poll(() => puts.length).toBe(1)
    expect(puts[0].domains).toEqual([
      {
        hostname: "api.example.test",
        https: true,
        ownership: "managed",
        protection: { username: "team", password: "correct horse battery" },
      },
    ])

    // Once the server holds a hash, saving something else keeps it and
    // sends no password.
    await page.goto("/deploy/7/settings/domains")
    await expect(password).toHaveAttribute("aria-pressed", "true")
    // The row says who signs in; its two fields are a layer over it, so the
    // list keeps one height per row.
    const signIn = page.getByRole("button", { name: "Password · team on api.example.test" })
    await expect(page.getByLabel("User name")).toHaveCount(0)
    await signIn.click()
    await expect(page.getByLabel("User name")).toHaveValue("team")
    await expect(page.locator("#domain-password-0")).toHaveAttribute("placeholder", "Unchanged")
    await page.keyboard.press("Escape")
    await https.click()
    await saveSettings(page)
    await expectSaved(page)
    await expect.poll(() => puts.length).toBe(2)
    expect(puts[1].domains).toEqual([
      {
        hostname: "api.example.test",
        https: false,
        ownership: "managed",
        protection: {
          username: "team",
          hash: "$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy",
        },
      },
    ])

    // Turning it off sends no protection at all.
    await password.click()
    await expect(signIn).toHaveCount(0)
    await expect(page.getByLabel("User name")).toHaveCount(0)
    await saveSettings(page)
    await expect.poll(() => puts.length).toBe(3)
    expect((puts[2].domains as Record<string, unknown>[])[0]).not.toHaveProperty("protection")
  })
})

for (const width of [390, 1440]) {
  test.describe(`Preview variable links at ${width}px`, () => {
    const touch = width === 390
    test.use({ hasTouch: touch, viewport: { width, height: touch ? 844 : 900 } })
    const query = "variable=LAB_MODE&scope=build&value=demo&without=runtime"

    for (const detail of [false, true]) {
      const area = detail ? "Preview" : "Automation"
      test(`${area} ignores variable remedies even after Variables opens`, async ({ page }) => {
        await mockProject(page)
        const writes: string[] = []
        let reads = 0
        // The fixture supplies production (12). Preview #51 has its own environment (52).
        await page.route("**/api/v1/deploy/7/**", async (route) => {
          const request = route.request()
          const path = new URL(request.url()).pathname
          if (request.method() !== "GET") {
            writes.push(request.method() + " " + path)
            return route.abort()
          }
          if (path !== "/api/v1/deploy/7/environments/52/configuration") return route.fallback()
          reads++
          return json(route, {
            revision: 1,
            build: { method: "recipe", recipe: "node" },
            variables: [],
            pending: { pending: false, desiredRevision: 1, changes: [] },
          })
        })
        const path = "/deploy/7/settings/automation" + (detail ? "/previews/51" : "")
        const address = path + "?" + query
        await page.goto(address)
        const owner = detail
          ? page.getByRole("region", { name: "About pr-42" })
          : page.getByRole("list", { name: "Preview environments" })
        // A phone's row keeps its verbs in its one menu.
        const inMenu = touch && !detail
        const opener = owner.getByRole("button", {
          name: inMenu ? "Actions for pr-42" : "Variables",
          exact: true,
        })
        await expect(opener).toBeVisible()
        await expect(page.getByRole("dialog")).toHaveCount(0)
        await expect(page).toHaveURL(address)
        expect(reads).toBe(0)
        if (touch) await opener.tap()
        else await opener.click()
        if (inMenu) await page.getByRole("menuitem", { name: "Variables", exact: true }).tap()

        const sheet = page.getByRole("dialog", { name: "Preview 42 variables" })
        await expect(sheet.getByLabel("Variable name", { exact: true })).toHaveValue("")
        await expect(sheet.getByLabel("Value", { exact: true })).toHaveValue("")
        await expect(sheet.getByRole("switch", { name: /^Build/ })).not.toBeChecked()
        await expect(sheet.getByRole("switch", { name: /^Runtime/ })).toBeChecked()
        await expect(sheet.getByRole("switch", { name: /^Release task/ })).not.toBeChecked()
        await expect(sheet.getByRole("button", { name: "Add variable", exact: true })).toBeVisible()
        await expect(page.getByRole("dialog")).toHaveCount(1)
        expect(reads).toBeGreaterThan(0)
        await page.keyboard.press("Escape")
        await expect(sheet).toBeHidden()
        await expect(page).toHaveURL(address)
        expect(writes).toEqual([])
      })
    }

    test("only Variables consumes the remedy and applies scopes to a draft", async ({ page }) => {
      await mockProject(page, { showcase: true })
      const writes: string[] = []
      await page.route("**/api/v1/deploy/7/**", async (route) => {
        const request = route.request()
        if (request.method() === "GET") return route.fallback()
        writes.push(request.method() + " " + new URL(request.url()).pathname)
        return route.abort()
      })
      const path = "/deploy/7/settings/variables"
      await page.goto(path + "?" + query)
      const add = page.getByRole("dialog", { name: "Add variable" })
      await expect(add.getByLabel("Variable name", { exact: true })).toHaveValue("LAB_MODE")
      await expect(add.getByLabel("Value", { exact: true })).toHaveValue("demo")
      await expect(add.getByRole("switch", { name: /^Build/ })).toBeChecked()
      await expect(add.getByRole("switch", { name: /^Runtime/ })).not.toBeChecked()
      await expect(page).toHaveURL(path)
      await add.getByRole("button", { name: "Cancel" }).click()
      await expect(add).toBeHidden()

      // LOG_LEVEL starts with runtime only. An existing variable ignores the suggested value.
      await page.goto(path + "?" + query.replace("LAB_MODE", "LOG_LEVEL"))
      const edit = page.getByRole("dialog", { name: "Edit variable" })
      await expect(edit.getByText("LOG_LEVEL", { exact: true })).toBeVisible()
      await expect(edit.getByLabel("Value", { exact: true })).toHaveValue("")
      await expect(edit.getByRole("switch", { name: /^Build/ })).toBeChecked()
      await expect(edit.getByRole("switch", { name: /^Runtime/ })).not.toBeChecked()
      await expect(page).toHaveURL(path)
      await edit.getByRole("button", { name: "Cancel" }).click()
      await expect(edit).toBeHidden()
      expect(writes).toEqual([])
    })
  })
}
