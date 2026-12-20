import { describe, expect, test } from "bun:test"
import {
  cardAnswering,
  cardKind,
  checkCanMove,
  siteEncryption,
  siteHour,
  siteStanding,
  siteTarget,
  worstFirst,
} from "./site-card"

const vhost = (overrides) => ({
  name: "app.example.com",
  kind: "nginx",
  path: "/etc/nginx/sites-available/app.example.com",
  enabledPath: "/etc/nginx/sites-enabled/app.example.com",
  enabled: true,
  formEditable: true,
  serverNames: ["app.example.com"],
  listen: ["443 ssl"],
  upstreams: ["http://127.0.0.1:3000"],
  tls: true,
  size: 100,
  ...overrides,
})

const target = (overrides) => ({
  site: "app.example.com",
  kind: "http",
  directive: "proxy_pass",
  address: "127.0.0.1:3000",
  file: "/etc/nginx/sites-available/app.example.com",
  line: 4,
  state: "up",
  ms: 4,
  ...overrides,
})

const cert = (overrides) => ({
  name: "app.example.com",
  path: "/etc/letsencrypt/live/app.example.com/fullchain.pem",
  domains: ["app.example.com"],
  issuer: "Let's Encrypt",
  notBefore: "2026-10-01T00:00:00Z",
  notAfter: "2026-12-30T00:00:00Z",
  daysLeft: 62,
  expired: false,
  expiring: false,
  selfSigned: false,
  source: "certbot",
  usedBy: ["app.example.com"],
  ...overrides,
})

const NOW = Date.parse("2026-10-29T00:00:00Z")

describe("a site card's state", () => {
  const app = { backend: "app" }

  test("a pending or failed check cannot make an application healthy", () => {
    for (const upstreamState of ["Checking", "Unknown"]) {
      const context = { ...app, upstreamState }
      expect(siteStanding(vhost(), [], context)).toEqual({ dot: "unknown", word: upstreamState })
      expect(siteStanding(vhost({ enabled: false }), [], context).word).toBe("Disabled")
      expect(
        siteStanding(vhost({ upstreams: [] }), [], { ...context, backend: "files" }).detail,
      ).toBe("static files")
    }
  })

  test("a site whose one upstream answers is serving, with how fast", () => {
    expect(siteStanding(vhost(), [target()], app)).toEqual({
      dot: "running",
      word: "Serving",
      detail: "answers in 4 ms",
    })
  })

  test("an upstream that takes no connection takes the place of Serving", () => {
    expect(siteStanding(vhost(), [target({ state: "refused", ms: undefined })], app)).toEqual({
      dot: "danger",
      word: "Not answering",
      detail: "upstream refused",
      tone: "danger",
    })
  })

  test("some of several down is partly down, counted", () => {
    const targets = [target({ state: "timeout" }), target({ address: "127.0.0.1:3001" })]
    expect(siteStanding(vhost(), targets, app)).toMatchObject({
      dot: "warning",
      word: "Partly down",
      detail: "1 of 2 upstreams down",
    })
  })

  test("several that all answer are counted, not timed", () => {
    const targets = [target(), target({ address: "127.0.0.1:3001" })]
    expect(siteStanding(vhost(), targets, app).detail).toBe("2 upstreams up")
  })

  test("what the file says comes before what the upstream says", () => {
    const down = [target({ state: "refused" })]
    expect(siteStanding(vhost({ enabled: false }), down, app)).toEqual({
      dot: "stopped",
      word: "Disabled",
    })
    expect(siteStanding(vhost({ broken: "dangling" }), down, app).word).toBe("Broken link")
    expect(siteStanding(vhost({ broken: "stale" }), down, app).word).toBe("Stale link")
  })

  test("a stopped engine serves nothing, whatever the file says", () => {
    expect(siteStanding(vhost(), [target()], { ...app, stopped: true })).toEqual({
      dot: "stopped",
      word: "Not serving",
      detail: "the engine is stopped",
    })
  })

  test("a leftover keeps its word whether its upstream answers or not", () => {
    const leftover = vhost({ name: "just-dashboard-env-9.conf" })
    expect(siteStanding(leftover, [target()], app)).toMatchObject({
      dot: "warning",
      word: "Leftover",
      detail: "answers in 4 ms",
    })
    expect(siteStanding(leftover, [target({ state: "refused" })], app)).toMatchObject({
      word: "Leftover",
      detail: "upstream refused",
    })
  })

  test("a folder or a redirect says what it is where there is nothing to check", () => {
    expect(siteStanding(vhost({ upstreams: [] }), [], { backend: "files" }).detail).toBe(
      "static files",
    )
    expect(siteStanding(vhost({ upstreams: [] }), [], { backend: "redirect" }).detail).toBe(
      "redirect",
    )
    expect(siteStanding(vhost(), [], app).detail).toBeUndefined()
  })

  test("a dynamic upstream is said not to be checked, not to answer", () => {
    expect(siteStanding(vhost(), [target({ state: "dynamic" })], app)).toMatchObject({
      word: "Serving",
      detail: "not checked",
    })
  })
})

describe("a site card's encryption", () => {
  test("TLS says what its certificate has left", () => {
    expect(siteEncryption(vhost(), cert(), NOW)).toEqual({
      word: "TLS",
      detail: "62 days left",
      tone: undefined,
    })
  })

  test("a certificate in its renewal window warns, and a refused one is danger", () => {
    const due = cert({ daysLeft: 12, expiring: true, notAfter: "2026-11-10T00:00:00Z" })
    expect(siteEncryption(vhost(), due, NOW).tone).toBe("warning")
    const gone = cert({ daysLeft: 0, expired: true, notAfter: "2026-10-20T00:00:00Z" })
    expect(siteEncryption(vhost(), gone, NOW)).toMatchObject({ detail: "Expired", tone: "danger" })
  })

  test("TLS with a certificate the inventory did not read says TLS alone", () => {
    expect(siteEncryption(vhost(), undefined, NOW)).toEqual({ word: "TLS" })
  })

  test("plain HTTP warns only where an application is behind it", () => {
    expect(siteEncryption(vhost({ tls: false }), undefined, NOW)).toEqual({
      word: "Plain HTTP",
      detail: "not encrypted",
      tone: "warning",
    })
    expect(siteEncryption(vhost({ tls: false, upstreams: [] }), undefined, NOW)).toEqual({
      word: "Plain HTTP",
      detail: undefined,
      tone: undefined,
    })
  })
})

describe("a site card's hour", () => {
  const hour = (overrides) => ({
    site: "app.example.com",
    file: "/var/log/nginx/app.access.log",
    engine: "nginx",
    status: "available",
    requests: 1260,
    errorRate: 0,
    bytes: 0,
    complete: true,
    points: [],
    ...overrides,
  })

  test("a quiet hour is its count and nothing under it", () => {
    expect(siteHour(hour())).toEqual({ word: "1.3k req/h", detail: undefined, tone: undefined })
  })

  test("failures are a share in the tone the rate earns", () => {
    expect(siteHour(hour({ errorRate: 0.02 }))).toEqual({
      word: "1.3k req/h",
      detail: "2% failed",
      tone: "warning",
    })
    expect(siteHour(hour({ errorRate: 0.162 })).detail).toBe("16.2% failed")
    expect(siteHour(hour({ errorRate: 1 })).detail).toBe("100% failed")
    expect(siteHour(hour({ errorRate: 0.2 })).tone).toBe("danger")
  })

  test("a record that cannot be read is no reading, not a quiet hour", () => {
    expect(siteHour(hour({ status: "unavailable" }))).toBeUndefined()
    expect(siteHour(undefined)).toBeUndefined()
  })
})

test("the card's kind drops the word its state column already says", () => {
  expect(cardKind("Leftover · its deployment was deleted")).toBe("Its deployment was deleted")
  expect(cardKind("shop · production")).toBe("shop · production")
})

// The address says where; the name says what, and only where the address
// does not already.
test("the card names what answers behind the site once", () => {
  const app = (name, address = "127.0.0.1:3000") => ({ kind: "app", name, address })
  const beside = { kind: "nginx site", destination: "http://127.0.0.1:3000" }
  expect(cardAnswering(app("node"), beside)).toBe("node")
  expect(
    cardAnswering(app("grafana", "grafana:3000"), {
      kind: "nginx site",
      destination: "http://grafana:3000",
    }),
  ).toBeUndefined()
  // A deployment's route is already called by its project.
  expect(cardAnswering(app("api"), { ...beside, kind: "api · production" })).toBeUndefined()
  // Nothing found on the port: the name is the address again.
  expect(cardAnswering(app("127.0.0.1:3000"), beside)).toBeUndefined()
  // What holds a published port for a container names nothing that answers.
  expect(cardAnswering(app("docker-proxy"), beside)).toBeUndefined()
  expect(
    cardAnswering({ kind: "files", name: "html", address: "/var/www/html" }, beside),
  ).toBeUndefined()
})

test("the cards lead with what fails and end with what is switched off", () => {
  const card = (name, dot) => ({ name, standing: { dot } })
  const order = worstFirst([
    card("plain", "running"),
    card("off", "stopped"),
    card("leftover", "warning"),
    card("fine", "running"),
    card("down", "danger"),
  ]).map((c) => c.name)
  expect(order).toEqual(["down", "leftover", "plain", "fine", "off"])
})

// The site's page carries what each account may do there, so a reader is
// never sent to the form, and a Docker ingress route with no file on the
// host still has its requests and TLS report to read.
test("every card opens the site's own page, named for what its visitors type", () => {
  expect(siteTarget(vhost({ name: "a b" }))).toEqual({
    href: "/proxy/sites/a%20b",
    verb: "Open app.example.com",
  })
  // The address keeps the file; the verb names the domain the card is titled with.
  expect(
    siteTarget(
      vhost({
        name: "just-dashboard-shop",
        kind: "caddy",
        path: "",
        serverNames: ["shop.example.com"],
      }),
    ),
  ).toEqual({ href: "/proxy/sites/just-dashboard-shop", verb: "Open shop.example.com" })
})

test("the cards wait for the upstream check only where its answer can move one", () => {
  const app = vhost({})
  const other = vhost({ name: "b.example.com" })
  expect(checkCanMove([app, other], false)).toBe(true)
  // Nothing read yet, one site, or an engine that serves nobody.
  expect(checkCanMove(undefined, false)).toBe(false)
  expect(checkCanMove([app], false)).toBe(false)
  expect(checkCanMove([app, other], true)).toBe(false)
  // Sites whose word the check does not decide.
  const fixed = [
    vhost({ enabled: false }),
    vhost({ name: "b.example.com", broken: "dangling" }),
    vhost({ name: "c.example.com", maintenance: true }),
  ]
  expect(checkCanMove(fixed, false)).toBe(false)
  expect(checkCanMove([...fixed, app], false)).toBe(true)
})
