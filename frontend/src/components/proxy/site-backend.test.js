import { describe, expect, test } from "bun:test"
import { backendOf, routeProduct, routeVerdict, siteBackend } from "./site-backend"

const listener = (port, extra = {}) => ({
  protocol: "tcp",
  family: "ipv4",
  address: "127.0.0.1",
  port,
  pid: 100 + port,
  process: "node",
  scope: "loopback",
  reach: "loopback",
  network: "loopback",
  exposed: false,
  ...extra,
})

const container = (port, name, image) =>
  listener(port, {
    process: "docker-proxy",
    manager: "container",
    container: { id: `id-${name}`, name, image, published: true },
  })

const site = (name, extra = {}) => ({
  name,
  kind: "nginx",
  path: `/etc/nginx/sites-available/${name}`,
  enabledPath: `/etc/nginx/sites-enabled/${name}`,
  enabled: true,
  formEditable: true,
  serverNames: [name],
  listen: ["443 ssl"],
  upstreams: [],
  tls: true,
  certPath: `/etc/letsencrypt/live/${name}/fullchain.pem`,
  modified: "",
  size: 0,
  ...extra,
})

const target = (vhost, address, state, extra = {}) => ({
  site: vhost.name,
  kind: "http",
  directive: "proxy_pass",
  address,
  file: vhost.path,
  line: 1,
  state,
  ...extra,
})

describe("what answers behind a route", () => {
  test("a loopback port is the container or the program listening on it", () => {
    const ports = [container(3001, "grafana", "grafana/grafana:11"), listener(3000)]
    expect(backendOf("http://127.0.0.1:3001", ports)).toEqual({
      product: "grafana",
      name: "grafana",
      address: "127.0.0.1:3001",
      container: "id-grafana",
    })
    expect(backendOf("http://localhost:3000/", ports)).toMatchObject({
      product: "nodejs",
      name: "node",
      address: "localhost:3000",
    })
  })

  test("without a port list, the owner the upstream check found names it", () => {
    expect(backendOf("http://127.0.0.1:8080", [], "python3")).toMatchObject({
      product: "python",
      name: "python3",
    })
  })

  test("a deployment's release names the project its website's icon is drawn by", () => {
    const release = container(3002, "jd-e4-r9", "3f2a1b0c9d8e")
    release.container.deployment = { projectId: 12, project: "shop", environment: "production" }
    expect(backendOf("http://127.0.0.1:3002", [release])).toMatchObject({ projectId: 12 })
  })

  test("a Docker name needs a matching container, and a hostname never names the product", () => {
    const ports = [container(5678, "n8n", "n8nio/n8n:1.62")]
    expect(backendOf("http://n8n:5678", ports)).toMatchObject({ product: "n8n", name: "n8n" })
    expect(backendOf("http://grafana:3000", []).product).toBeUndefined()
    expect(backendOf("https://grafana.example.com", ports).product).toBeUndefined()
  })

  test("a socket is the program its file is named for", () => {
    expect(backendOf("unix:/run/php/php8.3-fpm.sock", [])).toMatchObject({
      product: "php",
      address: "/run/php/php8.3-fpm.sock",
    })
  })

  // A guessed logo on an address nothing answers for would be the drawing
  // lying about the route.
  test("an address nothing names keeps no product", () => {
    expect(backendOf("http://127.0.0.1:8000", [])).toEqual({
      name: "127.0.0.1:8000",
      address: "127.0.0.1:8000",
    })
    expect(backendOf("http://10.0.0.7:9000", [])).toEqual({
      name: "10.0.0.7:9000",
      address: "10.0.0.7:9000",
    })
  })

  test("a site with no upstream serves files, redirects or its own configuration", () => {
    expect(siteBackend(site("docs", { roots: ["/var/www/docs"] }), [])).toMatchObject({
      kind: "files",
      address: "/var/www/docs",
    })
    expect(siteBackend(site("old", { redirects: ["https://new.example.com"] }), [])).toMatchObject({
      kind: "redirect",
    })
    expect(siteBackend(site("plain"), []).kind).toBe("config")
  })
})

test("the application leads the project, and a project leads its Docker runtime", () => {
  expect(routeProduct("grafana", "nodejs")).toBe("grafana")
  expect(routeProduct("docker", "n8n")).toBe("n8n")
  expect(routeProduct(undefined, "nginx")).toBe("nginx-static")
  expect(routeProduct("docker", undefined)).toBe("docker")
  expect(routeProduct("unknown", "unknown")).toBeUndefined()
})

describe("the verdict on the routes", () => {
  const a = site("a", { upstreams: ["http://127.0.0.1:1"] })
  const b = site("b", { upstreams: ["http://127.0.0.1:2", "http://127.0.0.1:3"] })

  test("says nothing until the upstreams were checked", () => {
    expect(routeVerdict([a, b], undefined)).toBeUndefined()
  })

  test("counts the routes down, then those partly down, then says all answer", () => {
    const report = (states) => ({
      checkedAt: "",
      targets: [
        target(a, "127.0.0.1:1", states[0]),
        target(b, "127.0.0.1:2", states[1]),
        target(b, "127.0.0.1:3", states[2]),
      ],
    })
    expect(routeVerdict([a, b], report(["refused", "up", "up"]))).toEqual({
      tone: "critical",
      label: "1 route down",
    })
    expect(routeVerdict([a, b], report(["up", "timeout", "up"]))).toEqual({
      tone: "warning",
      label: "1 route partly down",
    })
    expect(routeVerdict([a, b], report(["up", "up", "up"]))).toEqual({
      tone: "ok",
      label: "All 2 routes answering",
    })
  })
})

describe("a deployment's route", () => {
  const owner = { projectId: 7, environmentId: 175, project: "frontend", environment: "production" }
  const routed = (extra = {}) =>
    site("just-dashboard-env-175.conf", {
      kind: "caddy",
      serverNames: ["just-dashboard.com"],
      upstreams: ["http://10.0.0.3:3000"],
      owner,
      ...extra,
    })

  test("is drawn as its project where no socket names the container's address", () => {
    const backend = siteBackend(routed(), [])
    expect(backend.projectId).toBe(7)
    expect(backend.name).toBe("frontend")
    expect(backend.address).toBe("10.0.0.3:3000")
  })

  test("a leftover or disabled route does not inherit a new tenant on its old port", () => {
    const release = container(3000, "web-1", "node:22")
    release.container.deployment = { projectId: 99 }
    const upstreams = ["http://127.0.0.1:3000"]
    for (const route of [
      routed({ upstreams, owner: undefined }),
      routed({ upstreams, owner: { ...owner, archived: true } }),
      routed({ upstreams, enabled: false }),
    ]) {
      const backend = siteBackend(route, [release])
      expect(backend.projectId).toBeUndefined()
      expect(backend.product).toBeUndefined()
    }
  })

  test("keeps the name the sockets give, and an archived project names nothing", () => {
    const held = routed({ upstreams: ["http://127.0.0.1:3000"] })
    const sockets = [container(3000, "web-1", "node:22")]
    expect(siteBackend(held, sockets)).toMatchObject({ name: "web-1", projectId: 7 })
    const gone = siteBackend(routed({ owner: { ...owner, archived: true } }), [])
    expect(gone.name).toBe("10.0.0.3:3000")
    expect(gone.projectId).toBeUndefined()
  })
})
