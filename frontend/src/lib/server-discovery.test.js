import { expect, test } from "bun:test"
import { discoverServices } from "./server-discovery"

function container(name, image, composeStack, ports = []) {
  return {
    id: name,
    name,
    image,
    state: "running",
    composeStack,
    ports: ports.map((publicPort) => ({ publicPort, type: "tcp" })),
    labels: { secret: "not-for-welcome" },
    command: "--password not-for-welcome",
  }
}

test("two existing Compose projects and Nginx Proxy Manager stay distinct from this dashboard", () => {
  const found = discoverServices({
    containers: [
      { ...container("app-backend", "custom", "panel"), own: true },
      container("app-proxy", "caddy:2-alpine", "panel"),
      container("just-dashboard-updater", "custom"),
      container("web", "site:1", "shop"),
      container("db", "postgres:17", "shop"),
      container("edge", "registry:5000/jc21/nginx-proxy-manager:2@sha256:123", "front", [80, 443]),
    ],
    stacks: [{ name: "shop" }, { name: "front" }, { name: "panel" }],
    listeners: [
      { protocol: "tcp", port: 80, process: "docker-proxy" },
      { protocol: "tcp", port: 443, container: { image: "jc21/nginx-proxy-manager" } },
      { protocol: "tcp", port: 443, container: { image: "jc21/nginx-proxy-manager" } },
      { self: true, protocol: "tcp", port: 37249, process: "vpsd" },
      { self: true, protocol: "tcp", port: 8444, process: "caddy" },
      { self: true, protocol: "udp", port: 8444, process: "caddy" },
    ],
  })
  expect(found.projects).toEqual(["front", "shop"])
  expect(found.containers.map((c) => c.name)).toEqual(["web", "db", "edge"])
  expect(found.proxies).toEqual(["Nginx Proxy Manager"])
  expect(found.dashboardPort).toBe(8444)
  expect([...found.ports.keys()]).toEqual(["80/tcp", "443/tcp"])
  expect([...found.ports.get("80/tcp")]).toEqual(["Nginx Proxy Manager"])
  expect(JSON.stringify(found)).not.toContain("not-for-welcome")
})

test("a port guess stays tentative and private, ignored and backup files stay out", () => {
  const found = discoverServices({
    databases: {
      detail: "reduced",
      instances: [
        { label: "PostgreSQL", connections: [], kind: "server", user: "not-for-welcome" },
        { label: "Valkey", connections: [1], kind: "server" },
        { label: "Redis", confidence: "port", kind: "server" },
        { label: "SQLite", kind: "file", file: { holder: "application", path: "not-for-welcome" } },
        { engine: "mysql", ignored: true },
        { engine: "sqlite", self: true },
        ...["tool", "system", "backup", "self"].map((holder) => ({ file: { holder } })),
        { engine: "postgres", kind: "data" },
      ],
    },
  })
  expect(found.databases).toEqual([
    { label: "PostgreSQL", possible: false },
    { label: "Valkey", possible: false },
    { label: "Redis", possible: true },
    { label: "SQLite", possible: false },
  ])
})

test("software, exposed ports and stopped containers do not establish a TCP owner", () => {
  const found = discoverServices({
    containers: [
      { ...container("npm", "jc21/nginx-proxy-manager", "front", [443]), state: "exited" },
      { ...container("npm2", "node:24", "web"), ports: [{ privatePort: 80, type: "tcp" }] },
      container("app", "acme/nginx-proxy-manager-backup:1", "web"),
    ],
    proxy: { nginx: true, caddy: false, ingressState: "provisionable" },
    listeners: [
      { protocol: "udp", port: 443, process: "vpn" },
      { protocol: "tcp", port: 80, process: "traefik" },
      { protocol: "tcp", port: 80, process: "nginx" },
    ],
  })
  expect(found.proxies).toEqual(["nginx", "Nginx Proxy Manager", "Traefik"])
  expect(found.ports.has("443/tcp")).toBe(false)
  expect(found.ports.has("443/udp")).toBe(true)
  expect([...found.ports.get("80/tcp")]).toEqual(["Traefik", "nginx"])
  expect(found.dashboardPort).toBeUndefined()
  expect(found.projects).toEqual(["front", "web"])
})

test("either Docker read can stand alone and a fresh install has nothing to adopt", () => {
  const found = discoverServices({
    containers: [container("proxy", "caddy", "just-dashboard"), container("npm", "node", "alt")],
    stacks: [{ name: "alt", own: true }],
    proxy: { ingressState: "provisionable" },
  })
  expect(found.containers).toEqual([])
  expect(found.proxies).toEqual([])
  expect(found.projects).toEqual([])
  expect(
    discoverServices({ stacks: [{ name: "files-only" }, { name: "just-dashboard" }] }).projects,
  ).toEqual(["files-only"])
  expect(
    discoverServices({
      listeners: [
        { protocol: "tcp", port: 81, container: { image: "jlesage/nginx-proxy-manager:latest" } },
      ],
    }).proxies,
  ).toEqual(["Nginx Proxy Manager"])
})
