"use client"

import { readInventory } from "@/components/database/fleet/read"
import { useProxyStatusRead } from "@/components/proxy/proxy-context"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { get } from "@/lib/api"
import { discoverServices } from "@/lib/server-discovery"
import type { ComposeStack, Container, Listener, VHost } from "@/lib/types"

async function list<T>(path: string, signal: AbortSignal) {
  const rows = await get<T[]>(path, undefined, signal)
  if (!Array.isArray(rows)) throw new Error("Could not read the server inventory.")
  return rows
}

// The welcome screen already reads proxy status. Only operators get a Docker
// count, and only opening the review asks for the more expensive inventories.
export function useServerDiscovery(mode: "status" | "preview" | "review" | "migration") {
  const { can } = useAuth()
  const preview = can("read") && can("service.control") && mode !== "status"
  const migration = preview && mode === "migration"
  const review = preview && (mode === "review" || migration)
  // A review is checked again by drawing it anew, and what it says is what somebody goes by
  // when they turn a service off: each time, the server itself is asked.
  const remember = !migration
  const proxy = useProxyStatusRead(0, can("read"), migration ? "fresh" : "shared")
  const containers = usePoll((signal) => list<Container>("/docker/containers/", signal), 0, [], {
    enabled: preview,
    remember,
  })
  const stacks = usePoll((signal) => list<ComposeStack>("/docker/stacks/", signal), 0, [], {
    enabled: review,
    remember,
  })
  const databases = usePoll(readInventory, 0, [], { enabled: review, remember })
  const listeners = usePoll((signal) => list<Listener>("/ports", signal), 0, [], {
    enabled: review,
    remember,
  })
  const sites = usePoll((signal) => list<VHost>("/proxy/vhosts", signal), 0, [], {
    enabled: migration,
    remember,
  })
  const status = proxy.data?.value
  const sources = [
    { name: "containers", poll: containers },
    { name: "Compose projects", poll: stacks },
    {
      name: "databases",
      poll: databases,
      partial: databases.data?.scans.some((scan) => !scan.ok || scan.running || scan.truncated),
    },
    {
      name: "proxy status",
      poll: proxy,
      partial:
        !proxy.loading &&
        (!status ||
          typeof status.nginx !== "boolean" ||
          typeof status.caddy !== "boolean" ||
          ("ingressProblem" in status && status.ingressProblem)),
    },
    { name: "ports", poll: listeners },
    { name: "proxy sites", poll: sites },
  ]
  const incomplete = sources.filter(({ poll, partial }) => poll.error || partial)
  const inventory = {
    containers: preview ? containers.data : undefined,
    stacks: review ? stacks.data : undefined,
    databases: review ? databases.data : undefined,
    proxy: status,
    listeners: review ? listeners.data : undefined,
  }
  return {
    found: discoverServices(inventory),
    inventory: migration ? { ...inventory, sites: sites.data } : undefined,
    nginx: status?.nginx,
    hasProxy: status?.nginx || status?.caddy,
    loading: sources.filter(({ poll }) => poll.loading).map(({ name }) => name),
    incomplete: incomplete.map(({ name }) => name),
    // A failed inventory request affects every database. With a partial
    // response, the migration plan checks the selected instance's collector.
    unavailable: incomplete
      .filter(({ name, poll }) => name !== "databases" || poll.error)
      .map(({ name }) => name),
    retry: () => incomplete.forEach(({ poll }) => poll.refresh()),
  }
}
