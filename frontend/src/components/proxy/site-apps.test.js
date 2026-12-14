import { describe, expect, test } from "bun:test"
import { listenerAt, siteApp, upstreamEndpoint } from "./site-apps"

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
  modified: "2026-09-01T00:00:00Z",
  size: 100,
  ...overrides,
})

const listener = (overrides) => ({
  protocol: "tcp",
  family: "ipv4",
  address: "127.0.0.1",
  port: 3000,
  pid: 1400,
  process: "node",
  scope: "loopback",
  reach: "loopback",
  network: "loopback",
  exposed: false,
  ...overrides,
})

describe("upstreamEndpoint", () => {
  test("fills the port from the scheme", () => {
    expect(upstreamEndpoint("http://127.0.0.1")).toEqual({ host: "127.0.0.1", port: 80 })
    expect(upstreamEndpoint("https://api.internal/v1")).toEqual({ host: "api.internal", port: 443 })
    expect(upstreamEndpoint("http://[::1]:8080/")).toEqual({ host: "[::1]", port: 8080 })
  })

  test("a unix socket has no endpoint", () => {
    expect(upstreamEndpoint("http://unix:/run/app.sock")).toBeUndefined()
  })
})

describe("listenerAt", () => {
  test("finds the socket loopback reaches, the container's first", () => {
    const proxy = listener({ address: "0.0.0.0", process: "docker-proxy" })
    const container = listener({
      address: "0.0.0.0",
      process: "docker-proxy",
      container: { id: "c1", name: "grafana", image: "grafana/grafana:11" },
    })
    expect(listenerAt("http://127.0.0.1:3000", [proxy, container])).toBe(container)
  })

  test("never reads a remote upstream or a socket bound elsewhere", () => {
    expect(listenerAt("http://10.0.0.5:3000", [listener({})])).toBeUndefined()
    expect(listenerAt("http://127.0.0.1:3000", [listener({ address: "10.0.0.2" })])).toBeUndefined()
  })
})

describe("siteApp", () => {
  test("names a container by its image and a program by its name", () => {
    const grafana = listener({
      process: "docker-proxy",
      container: { id: "c1", name: "grafana", image: "grafana/grafana:11.2.0" },
    })
    expect(siteApp(vhost({}), [grafana], [])).toEqual({
      address: "127.0.0.1:3000",
      product: "grafana",
      name: "grafana",
    })
    expect(siteApp(vhost({}), [listener({})], [])).toEqual({
      address: "127.0.0.1:3000",
      product: "nodejs",
      name: "node",
    })
  })

  test("draws no logo it cannot read off the socket", () => {
    // An image that names nothing is Docker's, which says nothing of the app.
    const bare = listener({ container: { id: "c1", name: "shop", image: "c9051a2ac152" } })
    expect(siteApp(vhost({}), [bare], []).product).toBeUndefined()
    // No socket on the list: the port alone is not a product.
    expect(siteApp(vhost({ upstreams: ["http://127.0.0.1:5432"] }), [], [])).toEqual({
      address: "127.0.0.1:5432",
      product: undefined,
      name: undefined,
    })
  })

  test("follows an upstream block to its first server", () => {
    const site = vhost({
      upstreams: ["http://app_pool"],
      pools: [{ name: "app_pool", servers: ["127.0.0.1:3000", "127.0.0.1:3001"] }],
    })
    expect(siteApp(site, [listener({})], []).address).toBe("127.0.0.1:3000")
  })

  test("falls back to the health check's owner, and proxies nothing for a static site", () => {
    const health = [{ address: "127.0.0.1:3000", owner: "grafana-server", state: "up" }]
    expect(siteApp(vhost({}), [], health).product).toBe("grafana")
    expect(siteApp(vhost({ upstreams: [] }), [], [])).toBeUndefined()
  })
})
