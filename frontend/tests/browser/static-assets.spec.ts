import { expect, test } from "@playwright/test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * How the server answers for the files it copies into `public/`.
 *
 * None of them has a hash in its name, so each was answered with `max-age=0`
 * and a page's policy with a fresh nonce: opening an editor asked the server
 * about dozens of files it already had, one round trip each. The two runtimes
 * are served under their package's version and kept for good, the logos for a
 * day, and none of them is a page.
 */

const installed = (name: string): string =>
  JSON.parse(readFileSync(join(process.cwd(), "node_modules", name, "package.json"), "utf8"))
    .version

// What something that is not a page is answered with: no nonce, nothing may
// load, nothing may frame it.
const NOT_A_PAGE =
  "default-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

const monaco = `/monaco/${installed("monaco-editor")}/vs`
const fonts = `/excalidraw/${installed("@excalidraw/excalidraw")}/fonts`

test("the home screen launches through the same session check with local icons", async ({
  page,
  request,
}) => {
  await page.route("**/api/v1/**", (route) =>
    route.fulfill({ json: { authenticated: false, needsTotp: false, needsEnrollment: false } }),
  )
  await page.goto("/login")
  const link = page.locator('link[rel="manifest"]')
  await expect(link).toHaveAttribute("href", /^\/manifest\.webmanifest/)
  const manifest = await request.get((await link.getAttribute("href"))!)
  expect(manifest.ok()).toBe(true)
  expect(manifest.headers()["content-type"]).toContain("application/manifest+json")
  const app = await manifest.json()
  expect(app).toMatchObject({
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    name: "Just Dashboard",
    background_color: "#000000",
    theme_color: "#000000",
  })
  for (const size of [192, 512]) {
    const icon = app.icons.find((entry: { sizes: string }) => entry.sizes === `${size}x${size}`)
    expect(icon.src).toMatch(/^\/brand-logo\//)
    const response = await request.get(icon.src)
    expect(response.headers()["content-type"]).toBe("image/png")
    const png = await response.body()
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size])
  }
  await page.goto(app.start_url)
  await expect(page).toHaveURL(/\/login(?:\?|$)/)
  await expect(page.getByLabel("Username", { exact: true })).toBeVisible()
})

test("the copied runtimes are kept for good, under their version", async ({ request }) => {
  for (const path of [
    `${monaco}/loader.js`,
    `${monaco}/editor/editor.main.js`,
    `${fonts}/Virgil/Virgil-Regular.woff2`,
  ]) {
    const answer = await request.get(path)
    expect(answer.status(), path).toBe(200)
    expect(answer.headers()["cache-control"], path).toBe("public, max-age=31536000, immutable")
    expect(answer.headers()["content-security-policy"], path).toBe(NOT_A_PAGE)
  }
  // The address without a version serves no file any more (the shell answers
  // an unknown address with its own page), so nothing can be reading a copy
  // that an update would leave stale.
  const former = await request.get("/monaco/vs/loader.js")
  expect(former.headers()["content-type"]).toContain("text/html")
  const formerFont = await request.get("/excalidraw/fonts/Virgil/Virgil-Regular.woff2")
  expect(formerFont.headers()["content-type"]).toContain("text/html")
})

test("a logo is kept for a day and is not given a page's policy", async ({ request }) => {
  for (const path of ["/logos/alpine.svg", "/brand-logo/just-dashboard-horizontal.svg"]) {
    const answer = await request.get(path)
    expect(answer.status(), path).toBe(200)
    expect(answer.headers()["cache-control"], path).toBe(
      "public, max-age=86400, stale-while-revalidate=604800",
    )
    expect(answer.headers()["content-security-policy"], path).toBe(NOT_A_PAGE)
  }
})

test("an address under those folders that names no file is not a page either", async ({
  request,
}) => {
  // The proxy does not see these addresses, and the shell answers an unknown
  // one with its own page. Without a policy that page could be framed and
  // would run with none of the page's restrictions.
  for (const path of [
    "/logos/no-such-mark.svg",
    "/brand-logo/no-such-mark.svg",
    "/monaco/vs/loader.js",
    `${fonts}/no-such-face.woff2`,
  ]) {
    const answer = await request.get(path)
    expect(answer.headers()["content-type"], path).toContain("text/html")
    expect(answer.headers()["content-security-policy"], path).toBe(NOT_A_PAGE)
  }
})

test("a page still carries its own policy and is not kept", async ({ request }) => {
  const answer = await request.get("/login")
  expect(answer.status()).toBe(200)
  expect(answer.headers()["content-security-policy"]).toContain("script-src 'self' 'nonce-")
  expect(answer.headers()["cache-control"] ?? "").not.toContain("immutable")
})

test("the editor loads from the versioned folder", async ({ page }) => {
  const asked: string[] = []
  // Monaco's files arrive with the policy of something that is not a page.
  // Its workers start from blob URLs and take this page's policy, so they
  // still run; one that could not would say so on the console.
  const complaints: string[] = []
  page.on("console", (message) => {
    if (/web worker|Content Security Policy/i.test(message.text())) complaints.push(message.text())
  })
  page.on("request", (r) => {
    const { pathname } = new URL(r.url())
    if (pathname.startsWith("/monaco/")) asked.push(pathname)
  })
  const now = new Date().toISOString()
  await page.routeWebSocket("**/api/v1/**", () => {})
  await page.route("**/api/v1/**", (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
    if (path === "/auth/session")
      return json({
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read", "file.write"],
        user: {
          id: 1,
          username: "operator",
          role: "admin",
          totpEnabled: true,
          disabled: false,
          mustChangePassword: false,
          lastLoginAt: now,
          createdAt: now,
        },
      })
    if (path === "/files/places")
      return json({ home: "/srv", roots: ["/"], places: [], bookmarks: [], colours: {} })
    if (path === "/files/list")
      return json({ path: "/srv", parent: "/", entries: [], roots: ["/"] })
    if (path === "/files/read")
      return json({
        path: url.searchParams.get("path"),
        content: '{ "name": "atlas" }\n',
        size: 20,
        language: "json",
        binary: false,
        modeOctal: "0644",
      })
    if (path === "/files/preview")
      return json({
        path: "/srv/app.json",
        name: "app.json",
        modified: now,
        modeOctal: "0644",
        owner: "operator",
        group: "operator",
        kind: "text",
        size: 20,
        editable: true,
        language: "json",
        text: '{ "name": "atlas" }\n',
        lines: 1,
      })
    return json([])
  })
  await page.goto(`/files/editor?path=${encodeURIComponent("/srv/app.json")}`)
  await expect(page.locator(".monaco-editor").first()).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(".monaco-editor .view-lines").first()).toContainText("atlas")
  expect(asked.length).toBeGreaterThan(0)
  expect(asked.filter((path) => !path.startsWith(`${monaco}/`))).toEqual([])
  expect(complaints).toEqual([])
})
