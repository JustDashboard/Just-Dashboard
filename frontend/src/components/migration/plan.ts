import { foundAction, instanceName } from "@/components/database/connect/inventory"
import type { DbInstance, DbInventoryScan } from "@/components/database/fleet/types"
import { sectionHref } from "@/components/database/engine"
import { newDatabaseHref } from "@/components/database/shell/routes"
import { deploymentOf } from "@/components/docker/containers"
import { activeOwner } from "@/components/proxy/site-details"
import { sharedNames } from "@/components/proxy/site-order"
import { upstreamAddress } from "@/components/proxy/site-overview"
import { siteHref } from "@/components/proxy/site-tabs"
import {
  existingDatabases,
  proxyImage,
  type discoverServices,
  type ServerInventory,
} from "@/lib/server-discovery"
import type { ContainerPort, Listener, VHost } from "@/lib/types"

export const groups = {
  stack: "Compose projects",
  container: "Containers",
  database: "Databases",
  site: "Proxy sites",
}

export type Kind = keyof typeof groups
type Destination = { label: string; href: string }
export type Target = {
  kind: Kind
  id: string
  name: string
  detail: string
  ports: string[]
  action: Destination
  related?: Destination
  guidance: string
  /** An inspection can still help when management is unavailable. */
  blocked?: string
  /** Work that can be done in the destination before checking again. */
  pending?: string
}

type Discovery = ReturnType<typeof discoverServices>
type Inventory = ServerInventory & { sites?: VHost[] }

export function simpleIdentifier(id: string) {
  return /^[\w.:-]{1,180}$/.test(id)
}

function databaseCollector(db: DbInstance): DbInventoryScan["source"] {
  if (db.kind !== "server") return "files"
  // Live Compose services come from Docker. The compose collector only
  // contributes declarations without a container.
  if (db.source === "compose" && db.state === "declared") return "compose"
  if (db.source === "docker" || db.source === "compose") return "docker"
  if (db.confidence === "unit") return "units"
  if (db.confidence === "socket" || db.endpoints?.[0]?.kind === "unix") return "sockets"
  return "listeners"
}

// A different interface on the same port cannot confirm an explicit bind.
// A wildcard answers specific addresses within its own family.
function servesAddress(socket: Listener, host: string) {
  const bound = socket.address || "*"
  if (host === "localhost") {
    return ["*", "0.0.0.0", "::", "::1", "127.0.0.1"].includes(bound)
  }
  const v6 = host.includes(":")
  if (bound === "*") return !socket.family || socket.family === (v6 ? "ipv6" : "ipv4")
  return bound === host || bound === (v6 ? "::" : "0.0.0.0")
}

function missingUpstream(raw: string, sockets: Listener[]) {
  const at = upstreamAddress(raw)
  if (!at || !/^(?:localhost|127(?:\.\d+){3}|0\.0\.0\.0|::1|::)$/i.test(at.host)) return false
  return !sockets.some(
    (s) =>
      s.protocol.startsWith("tcp") && s.port === at.port && servesAddress(s, at.host.toLowerCase()),
  )
}

function published(ports: ContainerPort[] = []) {
  return ports.flatMap((binding) =>
    binding.publicPort
      ? [
          `${binding.publicPort}/${binding.type}${binding.privatePort ? ` → ${binding.privatePort}` : ""}`,
        ]
      : [],
  )
}

function stackHref(name: string) {
  return `/docker/stacks/${encodeURIComponent(name)}`
}

function siteTargets(
  { sites = [], listeners, proxy }: Inventory,
  found: Discovery,
  admin: boolean,
): Target[] {
  const ambiguous = sharedNames(sites)
  return sites.map((site) => {
    const owner = activeOwner(site)
    const duplicate = ambiguous.has(site.name)
    // Neither an upstream URL nor an arbitrary Caddy address is display text:
    // both can carry credentials. Show only plain host names and listen ports.
    const hosts = (site.serverNames ?? []).filter((host) => /^[*.a-z0-9_-]+$/i.test(host))
    const ports = new Set<string>()
    let absent: string | undefined
    for (const entry of site.listen ?? []) {
      const match = /^(?:(\[[^\]]+\]|[^:\s]+):)?(\d{1,5})(?:\s|$)/.exec(entry.trim())
      if (!match) continue
      const host = match[1]?.replace(/^\[|\]$/g, "")
      const protocol = /\bquic\b/.test(entry) ? "udp" : "tcp"
      const port = `${match[2]}/${protocol}`
      ports.add(port)
      if (
        !found.ports.has(port) ||
        (listeners &&
          host &&
          host !== "*" &&
          !listeners.some(
            (s) =>
              !s.self &&
              s.protocol === protocol &&
              s.port === Number(match[2]) &&
              servesAddress(s, host),
          ))
      ) {
        absent = port
      }
    }
    const silent =
      site.kind === "nginx" &&
      listeners &&
      site.upstreams?.some((url) => missingUpstream(url, listeners))
    const conflict = [...ports].find((port) => {
      const owners = found.ports.get(port)
      return owners?.size && !owners.has("nginx")
    })
    function siteProblem() {
      if (site.broken) return "Repair the broken site link before verifying."
      if (!site.enabled) return "This site is disabled. Check why before enabling it."
      if (site.maintenance) return "This site is in maintenance mode."
      if (proxy && !proxy[site.kind]) return "The configured proxy engine is unavailable."
      if (silent)
        return "A local upstream has no matching TCP listener. Check the application and port."
      if (listeners && absent)
        return `No listener was found on ${absent}. Check the proxy and its configuration.`
      if (site.kind === "nginx" && conflict)
        return `Another proxy was found on ${conflict}. Check the bindings in Ports before switching traffic.`
    }
    const blocked = duplicate
      ? "Several files share this name. Resolve the ambiguity in Sites first."
      : owner
        ? "A deployment writes this route. Manage the domain in that project."
        : !admin
          ? "Only an administrator can change proxy configuration."
          : undefined
    return {
      kind: "site",
      id: `${site.kind}:${site.layout ?? ""}:${site.name}`,
      name: site.name,
      detail: [
        site.kind,
        site.layout,
        hosts.join(", "),
        site.tls && "TLS",
        site.enabled ? "enabled" : "disabled",
      ]
        .filter(Boolean)
        .join(" · "),
      ports: [...ports],
      action: duplicate
        ? { label: "Inspect sites", href: "/proxy/sites" }
        : { label: "Inspect site", href: siteHref(site.name) },
      related: owner
        ? { label: "Project domains", href: `/deploy/${owner.projectId}/settings/domains` }
        : undefined,
      guidance: site.formEditable
        ? "Check domains, upstreams and TLS in Settings. Review the preview and config test before saving."
        : "Inspect the existing route and logs. Keep the original configuration under its current owner.",
      blocked,
      pending: siteProblem(),
    }
  })
}

export function migrationTargets(inventory: Inventory, found: Discovery, admin: boolean): Target[] {
  const containers = new Map(inventory.containers?.map((c) => [c.id, c]))
  const stacks = new Map(inventory.stacks?.map((s) => [s.name, s]))
  const targets: Target[] = []
  const deployed = new Set<string>()
  const projectPorts = new Map<string, string[]>()
  for (const { id, name, composeStack, state } of found.containers) {
    const c = containers.get(id)
    if (!c || !id) continue
    const ports = published(c.ports)
    if (composeStack) {
      const bindings = projectPorts.get(composeStack) ?? []
      bindings.push(...ports)
      projectPorts.set(composeStack, bindings)
    }
    const proxy = proxyImage(c.image)
    const managed = deploymentOf(c)
    if (managed && composeStack) deployed.add(composeStack)
    const npm = proxy === "Nginx Proxy Manager" && admin && inventory.proxy?.nginx
    targets.push({
      kind: "container",
      id,
      name,
      detail: [proxy, composeStack, state, c.health].filter(Boolean).join(" · "),
      ports,
      action: { label: "Inspect container", href: `/docker/containers/${encodeURIComponent(id)}` },
      related: npm
        ? { label: "Sites", href: "/proxy/sites" }
        : composeStack
          ? { label: "Compose project", href: stackHref(composeStack) }
          : undefined,
      guidance: npm
        ? "Keep Nginx Proxy Manager serving traffic. A local administrator can preview its export under Sites → Import. Review each imported site separately."
        : proxy
          ? "Inspect this proxy in Docker. Keep its routes with their current owner until you have tested a replacement separately."
          : composeStack
            ? "Inspect logs and mounts here. Make lasting changes in the Compose project that created this container."
            : "Manage this container in place. Check its mounts, published ports and logs before changing anything.",
      blocked: managed
        ? "A deployment manages this container. Use its project for changes."
        : undefined,
      pending:
        state !== "running" ||
        c.health === "unhealthy" ||
        c.health === "starting" ||
        (c.hasHealthcheck && c.health !== "healthy")
          ? "Check the container state and logs. Wait for it to run and pass any health check."
          : undefined,
    })
  }

  for (const name of found.projects) {
    const stack = stacks.get(name)
    const services = stack?.services ?? []
    targets.push({
      kind: "stack",
      id: name,
      name,
      detail: [stack?.state ?? "State unknown", ...services.map((s) => s.name)].join(" · "),
      ports: [
        ...new Set([
          ...services.flatMap((s) => published(s.ports)),
          ...(projectPorts.get(name) ?? []),
        ]),
      ],
      action: { label: "Inspect project", href: stackHref(name) },
      guidance:
        "Review the existing Compose file and its preview in Docker. A new deployment starts a second copy. Avoid reusing fixed names, ports or writable volumes.",
      blocked: deployed.has(name)
        ? "A deployment manages this stack. Use its project for changes."
        : !stack?.managed
          ? "The Compose file is unavailable. Check the original directory and file access."
          : !admin
            ? "Only an administrator can edit or run a Compose project."
            : undefined,
      pending: stack?.orphans?.length
        ? "Check the containers this Compose file no longer declares."
        : stack?.state !== "running"
          ? "Check the project’s services and logs before verifying."
          : undefined,
    })
  }

  for (const db of existingDatabases(inventory.databases)) {
    if (!db.key) continue
    const connection = db.connections?.find((id) => Number.isSafeInteger(id) && id > 0)
    const key = simpleIdentifier(db.key) ? db.key : undefined
    const scan = inventory.databases?.scans?.find((scan) => scan.source === databaseCollector(db))
    const possible = db.confidence === "port" && !connection
    const action = foundAction(db, false, inventory.databases?.kernelProblems?.[db.key])
    const connect = admin && !possible && action.kind !== "none" && action.kind !== "look"
    const blocked = connection
      ? undefined
      : possible
        ? "Only a port suggests this engine. Confirm its identity in Databases before connecting."
        : !admin
          ? "An administrator must save the first connection."
          : !connect
            ? "No connection is available for this instance. Check the driver and service in Databases."
            : undefined
    targets.push({
      kind: "database",
      id: db.key,
      name: instanceName(db) || db.label || db.engine,
      detail: [
        possible ? `Possible ${db.label || db.engine}` : db.label || db.engine,
        db.source,
        db.state,
        connection ? "Connection saved" : "No saved connection",
      ]
        .filter(Boolean)
        .join(" · "),
      ports: [
        ...new Set(
          (db.endpoints ?? []).flatMap((endpoint) =>
            endpoint.port ? [`${endpoint.port} (${endpoint.kind})`] : [],
          ),
        ),
      ],
      action: connection
        ? { label: "Open connection", href: sectionHref(connection) }
        : connect
          ? { label: "Review connection", href: newDatabaseHref({ mode: "found", key }) }
          : { label: "Inspect databases", href: "/databases" },
      guidance: connection
        ? "Use the saved connection to check the engine, expected schema and data with a read."
        : key
          ? "Check the engine and address in Databases. Connect just this instance with the least access needed. Saving a connection leaves its data in place."
          : "Choose this instance again in Found. Its identifier stays out of the link. Check its location before saving a connection.",
      blocked,
      pending: !connection
        ? "No saved connection matches this instance yet."
        : db.kind === "server" && db.state !== "running"
          ? "The database server is not running."
          : !scan?.ok || scan.running || scan.truncated
            ? "Cannot verify without a complete scan for this database."
            : undefined,
    })
  }
  return [...targets, ...siteTargets(inventory, found, admin)]
}

export function checkProblem(target: Target, incomplete: string[]) {
  const needs = {
    stack: ["containers", "Compose projects", "ports"],
    container: ["containers", "ports"],
    database: ["databases"],
    site: ["proxy status", "proxy sites", "ports"],
  }[target.kind]
  const missing = incomplete.filter((source) => needs.includes(source))
  if (missing.length) return `Cannot verify without current readings for ${missing.join(", ")}.`
  return target.blocked ?? target.pending
}
