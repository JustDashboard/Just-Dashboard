import { describe, expect, test } from "bun:test"
import { BLANK } from "../site-presets"
import { checkField, newSiteHref, routeProblem, siteStep, target } from "./validation"

const site = { ...BLANK, name: "new", domains: ["app.test"] }

describe("New site", () => {
  test("the address has only the step and an escaped source, including a site named new", () => {
    expect(siteStep("unknown")).toBe("kind")
    expect(siteStep("review")).toBe("review")
    expect(newSiteHref("kind", null)).toBe("/proxy/new")
    expect(newSiteHref("routing", "new")).toBe("/proxy/new?copy=new&step=routing")
    expect(newSiteHref("review", "app+test")).toBe("/proxy/new?copy=app%2Btest&step=review")
  })

  test("a domain, an available name and the chosen kind's target are required", () => {
    expect(routeProblem(BLANK)).toContain("domain")
    expect(routeProblem(site, "Taken")).toContain("file name")
    expect(routeProblem({ ...site, upstream: " " })).toContain("app")
    expect(routeProblem({ ...site, kind: "redirect" })).toContain("redirect")
    expect(routeProblem({ ...site, kind: "static" })).toContain("directory")
    expect(routeProblem({ ...site, kind: "php", root: "/srv/blog" })).toContain("socket")
    for (const [spec, expected] of [
      [site, site.upstream],
      [{ ...site, kind: "php", root: "/srv/blog", phpSocket: "/run/php.sock" }, "/srv/blog"],
      [{ ...site, kind: "static", root: "/srv/blog" }, "/srv/blog"],
      [{ ...site, kind: "redirect", redirectTo: "https://app.test" }, "https://app.test"],
    ]) {
      expect(routeProblem(spec)).toBeUndefined()
      expect(target(spec)).toBe(expected)
    }
  })

  test("a pool needs a live member and can send a failed probe back to that member", () => {
    const servers = [{ address: "localhost:8081", down: true }]
    const spec = { ...site, pool: { servers, scheme: "https" } }
    expect(routeProblem(spec)).toContain("server")
    servers.push({ address: "localhost:8082" })
    expect(routeProblem(spec)).toBeUndefined()
    expect(target(spec)).toBe("localhost:8081, localhost:8082")
    expect(checkField(spec, "upstream:https://localhost:8082/")).toBe("site-pool-1-address")
  })

  test("checks map to the input that provided the probed value", () => {
    const spec = {
      ...site,
      basicAuthFile: "/auth",
      locations: [
        { path: "/files", root: "/srv", basicAuthFile: "/special" },
        { path: "/docs", upstream: "http://docs" },
      ],
    }
    for (const [check, field] of Object.entries({
      "dns:app.test": "domains",
      "cert-domains": "cert",
      "cert-expiry": "cert",
      key: "key",
      "auth:/auth": "auth",
      "auth:/special": "loc-0-auth",
      "root:/files": "loc-0-root",
      "upstream:http://docs": "loc-1-upstream",
      "upstream:http://127.0.0.1:3000": "upstream",
    })) {
      expect(checkField(spec, check)).toBe("site-" + field)
    }
    expect(
      checkField(
        { ...site, kind: "php", phpSocket: "/run/php.sock" },
        "upstream:unix:/run/php.sock",
      ),
    ).toBe("site-php-socket")
    expect(checkField(spec, "unexpected-id")).toBeUndefined()
  })
})
