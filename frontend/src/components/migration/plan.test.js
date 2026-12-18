import { expect, test } from "bun:test"
import { discoverServices, webBindings } from "@/lib/server-discovery"
import { checkProblem, migrationTargets } from "./plan"

const project = { name: "shop", managed: true, state: "running", services: [] }
const binding = { type: "tcp", publicPort: 443, privatePort: 8443 }
const app = {
  name: "web",
  id: "a3f1",
  state: "running",
  image: "jc21/nginx-proxy-manager",
  composeStack: "shop",
  ports: [binding],
}
const database = {
  kind: "server",
  key: "docker:pg",
  name: "pg",
  label: "PostgreSQL",
  source: "docker",
  state: "running",
  driver: "postgres",
  credentials: "needed",
  connectable: true,
  endpoints: [{ kind: "tcp", port: 5432 }],
  connections: [],
}
const site = {
  name: "shop.conf",
  kind: "nginx",
  layout: "sites-available",
  serverNames: ["shop.example.org"],
  enabled: true,
  formEditable: true,
  tls: true,
  listen: ["[::]:443 ssl", "443 ssl"],
  upstreams: [],
}
function plan(inventory, admin = true) {
  return migrationTargets(inventory, discoverServices(inventory), admin)
}

test("the selected workload has its own page, ownership and actual published ports", () => {
  const inventory = {
    containers: [app, { ...app, id: "private", name: "backend", composeStack: "panel", own: true }],
    stacks: [
      { ...project, services: [{ name: "web", ports: [binding] }] },
      { name: "panel", own: true },
    ],
    proxy: { nginx: true },
    listeners: [
      { protocol: "udp", port: 80 },
      { protocol: "tcp", port: 443, process: "docker-proxy" },
    ],
  }
  const [container, stack] = plan(inventory)
  expect(plan(inventory)).toHaveLength(2)
  expect(container.action.href).toBe("/docker/containers/a3f1")
  expect(container.related.href).toBe("/proxy/sites")
  expect(stack.action.href).toBe("/docker/stacks/shop")
  expect(stack.ports).toEqual(["443/tcp → 8443"])
  expect(webBindings(discoverServices(inventory))).toEqual(["443 (Nginx Proxy Manager)"])
  expect(checkProblem(stack, ["databases"])).toBeUndefined()
  expect(checkProblem(stack, ["ports"])).toContain("Cannot verify")
  expect(plan(inventory, false)[1].blocked).toContain("administrator")
  expect(plan({ stacks: [{ ...project, managed: false }] })[0].blocked).toContain("file")
  expect(plan({ stacks: [{ ...project, state: "partial" }] })[0].pending).toContain("services")
  for (const state of [{ state: "exited" }, { health: "unhealthy" }, { health: "starting" }]) {
    expect(checkProblem(plan({ containers: [{ ...app, ...state }] })[0], [])).toContain("logs")
  }
})

test("a connection must match this instance before it can be verified", () => {
  const db = (changes = {}, admin = true) =>
    plan(
      {
        databases: {
          instances: [{ ...database, ...changes }],
          scans: [{ source: "docker", ok: true }],
        },
      },
      admin,
    )[0]
  expect(db().action.href).toBe("/databases/new?mode=found&key=docker%3Apg")
  expect(db().pending).toContain("No saved connection")
  expect(db({}, false).blocked).toContain("administrator")
  expect(db({ confidence: "port" }).blocked).toContain("Only a port")
  expect(db({ driver: "", connectable: false }).blocked).toContain("driver")
  expect(db({ ignored: true })).toBeUndefined()
  expect(db({ self: true })).toBeUndefined()
  const saved = db({ connections: [19] }, false)
  expect(saved.action.href).toBe("/databases/19")
  expect(checkProblem(saved, [])).toBeUndefined()
  expect(checkProblem(saved, ["databases"])).toContain("Cannot verify")
  expect(db({ state: "inactive", connections: [19] }).pending).toContain("not running")
})

test("paths never enter a database link and unrelated scans do not block a verified instance", () => {
  const file = {
    ...database,
    key: "file:/srv/private/tenant/notes.db",
    name: "notes.db",
    driver: "sqlite",
    kind: "file",
    source: "file",
    state: "file",
  }
  const files = { source: "files", ok: true, truncated: true }
  const docker = { source: "docker", ok: true }
  const target = (instance, scans) => plan({ databases: { instances: [instance], scans } })[0]
  expect(target(file, [files]).action.href).toBe("/databases/new?mode=found")
  expect(
    target({ ...database, key: "host:/run/postgres.sock" }, [docker]).action.href,
  ).not.toContain("key=")
  const saved = { ...database, connections: [2] }
  expect(checkProblem(target(saved, [docker, files]), [])).toBeUndefined()
  expect(checkProblem(target({ ...saved, source: "compose" }, [docker, files]), [])).toBeUndefined()
  expect(checkProblem(target(saved, [files]), [])).toContain("Cannot verify")
  expect(checkProblem(target(saved, [{ ...docker, ok: false }]), [])).toContain("Cannot verify")
  expect(checkProblem(target({ ...file, connections: [2] }, [docker, files]), [])).toContain(
    "Cannot verify",
  )
  expect(
    checkProblem(target({ ...file, connections: [2] }, [{ ...files, truncated: false }]), []),
  ).toBeUndefined()
})

test("a local upstream and an explicit listen address need a compatible socket", () => {
  const match = (listen, upstreams, address) =>
    plan({
      sites: [{ ...site, listen, upstreams }],
      listeners: [{ protocol: "tcp", process: "nginx", port: 3000, address }],
    })[0].pending
  expect(match([], ["http://127.0.0.1:3000"], "10.0.0.2")).toContain("upstream")
  expect(match([], ["http://127.0.0.1:3000"], "127.0.0.2")).toContain("upstream")
  expect(match([], ["http://127.0.0.1:3000"], "0.0.0.0")).toBeUndefined()
  expect(match(["10.0.0.2:3000 ssl"], [], "127.0.0.1")).toContain("No listener")
  expect(match(["10.0.0.2:3000 ssl"], [], "0.0.0.0")).toBeUndefined()
  expect(match(["[::1]:3000"], [], "0.0.0.0")).toContain("No listener")
  expect(match(["[::1]:3000"], [], "::")).toBeUndefined()
})

test("a proxy site is checked by name, listener, ownership and configuration", () => {
  const one = (changes = {}) => plan({ sites: [{ ...site, ...changes }], listeners: [] })[0]
  expect(one().action.href).toBe("/proxy/sites/shop.conf")
  expect(one().ports).toEqual(["443/tcp"])
  expect(one().pending).toContain("No listener")
  const live = (process) =>
    plan({ sites: [site], listeners: [{ protocol: "tcp", port: 443, process }] })[0]
  expect(live("nginx").pending).toBeUndefined()
  expect(live("traefik").pending).toContain("Another proxy")
  expect(one({ broken: "stale" }).pending).toContain("broken")
  expect(one({ enabled: false }).pending).toContain("disabled")
  expect(one({ upstreams: ["http://127.0.0.1:8080"] }).pending).toContain("listener")
  expect(one({ owner: { projectId: 7 } }).related.href).toBe("/deploy/7/settings/domains")
  expect(one({ owner: { projectId: 7 } }).blocked).toContain("deployment")
  const duplicate = plan({ sites: [site, { ...site, layout: "conf.d" }] })
  expect(duplicate.every((target) => target.blocked && target.action.href === "/proxy/sites")).toBe(
    true,
  )
  expect(duplicate[0].id).not.toBe(duplicate[1].id)
  expect(checkProblem(one(), ["proxy status"])).toContain("Cannot verify")
})

test("commands, credentials, file paths, listener arguments and raw upstreams stay out of the plan", () => {
  const privateValue = "must-not-be-displayed"
  const inventory = {
    containers: [{ ...app, labels: { token: privateValue }, command: privateValue }],
    stacks: [{ ...project, workingDir: privateValue }],
    sites: [
      {
        ...site,
        serverNames: [`https://u:${privateValue}@example.org`],
        upstreams: [`http://u:${privateValue}@127.0.0.1`],
        path: privateValue,
      },
    ],
    listeners: [{ port: 443, protocol: "tcp", cmdline: privateValue }],
    databases: {
      instances: [
        { ...database, user: privateValue, database: privateValue, evidence: [privateValue] },
      ],
    },
  }
  expect(JSON.stringify(plan(inventory))).not.toContain(privateValue)
})
