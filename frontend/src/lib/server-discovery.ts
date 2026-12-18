import { privateState } from "@/components/database/connect/inventory"
import type { DbInventory } from "@/components/database/fleet/types"
import { dashboardProjects, isDashboards } from "@/components/docker/containers"
import type { ProxyStatus } from "@/components/proxy/proxy-context"
import type { ComposeStack, Container, Listener } from "@/lib/types"

const PROXIES = new Map([
  ["nginx-proxy-manager", "Nginx Proxy Manager"],
  ["nginxproxymanager", "Nginx Proxy Manager"],
  ["nginx-proxy", "nginx-proxy"],
  ["nginx", "nginx"],
  ["caddy", "Caddy"],
  ["caddy-docker-proxy", "Caddy"],
  ["traefik", "Traefik"],
  ["haproxy", "HAProxy"],
  ["swag", "SWAG"],
  ["httpd", "Apache"],
  ["apache2", "Apache"],
])

// A product name is evidence of software, never evidence that it owns a
// particular port. In particular, a container called "npm" may just run Node.
export function proxyImage(image = "") {
  const repository = image.split("@")[0].split("/").pop()!.split(":")[0]
  return PROXIES.get(repository.toLowerCase())
}

export type ServerInventory = {
  containers?: Container[]
  stacks?: ComposeStack[]
  databases?: DbInventory
  proxy?: ProxyStatus
  listeners?: Listener[]
}

export function existingDatabases(databases: DbInventory | undefined) {
  return (databases?.instances ?? []).filter(
    (db) =>
      !db.ignored &&
      !privateState(db) &&
      db.file?.holder !== "self" &&
      db.file?.holder !== "backup" &&
      db.kind !== "data",
  )
}

// Independent snapshots. Keep the identities needed for a later inspection,
// without copying commands, labels, credentials, file paths or scan errors.
export function discoverServices({
  containers = [],
  stacks = [],
  databases,
  proxy,
  listeners = [],
}: ServerInventory) {
  const own = dashboardProjects(containers)
  for (const stack of stacks) if (stack.own) own.add(stack.name)
  const others = containers.filter((c) => !c.own && !isDashboards(c, own))
  const projects = new Set(stacks.filter((s) => !own.has(s.name)).map((s) => s.name))
  const proxies = new Set<string>()
  if (proxy?.nginx) proxies.add("nginx")
  if (proxy?.caddy) proxies.add("Caddy")

  // Fold both address families and Docker's matching publication into one
  // reading per protocol and port. A bind says nothing about public reach.
  const ports = new Map<string, Set<string>>()
  function occupied(protocol: string, port: number, owner?: string) {
    const key = `${port}/${protocol}`
    if (!ports.has(key)) ports.set(key, new Set())
    if (owner) ports.get(key)!.add(owner)
  }

  for (const container of others) {
    if (container.composeStack) projects.add(container.composeStack)
    const product = proxyImage(container.image)
    if (product) proxies.add(product)
    if (container.state !== "running" && container.state !== "paused") continue
    for (const binding of container.ports ?? []) {
      if (binding.publicPort) occupied(binding.type, binding.publicPort, product)
    }
  }

  const dashboardPorts = new Set<number>()
  for (const listener of listeners) {
    const { container, process, port, protocol } = listener
    if (listener.self || (container?.project && own.has(container.project))) {
      // The dashboard has three listeners. Only its private Caddy is the
      // port to put in a URL, and a tunnel may use a different local port.
      if (protocol === "tcp" && (container?.service === "proxy" || process === "caddy")) {
        dashboardPorts.add(port)
      }
      continue
    }
    const product = container ? proxyImage(container.image) : PROXIES.get(process)
    if (product) proxies.add(product)
    occupied(protocol, port, product)
  }

  const instances = existingDatabases(databases).map((db) => ({
    label: db.label || db.engine,
    possible: db.confidence === "port",
  }))

  return {
    containers: others.map(({ id, name, composeStack, state }) => ({
      id,
      name,
      composeStack,
      state,
    })),
    projects: [...projects].sort(),
    databases: instances,
    proxies: [...proxies],
    ports,
    dashboardPort: dashboardPorts.size === 1 ? [...dashboardPorts][0] : undefined,
  }
}

// Name an owner once when it holds both web ports.
export function webBindings(found: ReturnType<typeof discoverServices>) {
  const web = [80, 443].filter((port) => found.ports.has(`${port}/tcp`))
  const owners = web.map((port) => [...found.ports.get(`${port}/tcp`)!].sort().join(", "))
  const same = web.length === 2 && owners[0] === owners[1]
  return web.map((port, i) =>
    owners[i] && (!same || i > 0) ? `${port} (${owners[i]})` : String(port),
  )
}
