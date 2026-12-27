import { describe, expect, test } from "bun:test"
import { listenerAt, upstreamEndpoint } from "./site-apps"
import { siteBackend } from "./site-backend"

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
    expect(listenerAt("http://127.0.0.2:3000", [listener({})])).toBeUndefined()
    expect(listenerAt("http://127.0.0.1:3000", [listener({ address: "10.0.0.2" })])).toBeUndefined()
  })
})

describe("siteBackend", () => {
  test("names a container by its image and a program by its name", () => {
    const grafana = listener({
      process: "docker-proxy",
      container: { id: "c1", name: "grafana", image: "grafana/grafana:11.2.0" },
    })
    expect(siteBackend(vhost({}), [grafana])).toMatchObject({
      address: "127.0.0.1:3000",
      product: "grafana",
      name: "grafana",
    })
    expect(siteBackend(vhost({}), [listener({})])).toMatchObject({
      address: "127.0.0.1:3000",
      product: "nodejs",
      name: "node",
    })
  })

  test("a container confirms Docker but a familiar port alone names nothing", () => {
    const bare = listener({ container: { id: "c1", name: "shop", image: "c9051a2ac152" } })
    expect(siteBackend(vhost({}), [bare]).product).toBe("docker")
    const local = vhost({ upstreams: ["http://127.0.0.1:5432"] })
    expect(siteBackend(local, []).product).toBeUndefined()
    expect(
      siteBackend(local, [listener({ port: 5432, process: "unknown" })]).product,
    ).toBeUndefined()
  })

  test("follows a pool to its first member, including its deployment", () => {
    const site = vhost({
      upstreams: ["http://app_pool"],
      pools: [{ name: "app_pool", servers: ["127.0.0.1:3000", "127.0.0.1:3001"] }],
    })
    const release = listener({
      container: { id: "abc", name: "jd-e7-r10", image: "123abc", deployment: { projectId: 7 } },
    })
    expect(siteBackend(site, [release])).toMatchObject({
      address: "127.0.0.1:3000",
      product: "docker",
      projectId: 7,
    })
  })

  test("only the matching upstream check can identify a program", () => {
    const site = vhost({})
    const unrelated = { file: site.path, address: "127.0.0.1:3100", owner: "grafana-server" }
    const check = { ...unrelated, address: "127.0.0.1:3000", owner: "docker-proxy" }
    expect(siteBackend(site, [], { targets: [unrelated] }).product).toBeUndefined()
    expect(siteBackend(site, [], { targets: [unrelated, check] }).product).toBe("docker")
    const grafana = { ...check, owner: "grafana-server" }
    expect(siteBackend(site, [], { targets: [grafana] }).product).toBe("grafana")
    expect(siteBackend(vhost({ upstreams: [] }), [listener({})]).product).toBeUndefined()
  })
})
