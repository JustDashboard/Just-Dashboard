"use client"

import { readInventory } from "@/components/database/fleet/read"
import { useProxyStatusRead } from "@/components/proxy/proxy-context"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { get } from "@/lib/api"
import { discoverServices } from "@/lib/server-discovery"
import type { ComposeStack, Container, Listener } from "@/lib/types"

async function list<T>(path: string, signal: AbortSignal) {
  const rows = await get<T[]>(path, undefined, signal)
  if (!Array.isArray(rows)) throw new Error("Could not read the server inventory.")
  return rows
}

// The welcome screen already reads proxy status. Only operators get a Docker
// count, and only opening the review asks for the more expensive inventories.
export function useServerDiscovery(mode: "status" | "preview" | "review") {
  const { can } = useAuth()
  const preview = can("read") && can("service.control") && mode !== "status"
  const review = preview && mode === "review"
  const proxy = useProxyStatusRead(0, can("read"))
  const containers = usePoll((signal) => list<Container>("/docker/containers/", signal), 0, [], {
    enabled: preview,
  })
  const stacks = usePoll((signal) => list<ComposeStack>("/docker/stacks/", signal), 0, [], {
    enabled: review,
  })
  const databases = usePoll(readInventory, 0, [], { enabled: review })
  const listeners = usePoll((signal) => list<Listener>("/ports", signal), 0, [], {
    enabled: review,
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
        status &&
        (typeof status !== "object" || ("ingressProblem" in status && status.ingressProblem)),
    },
    { name: "ports", poll: listeners },
  ]
  const incomplete = sources.filter(({ poll, partial }) => poll.error || partial)
  return {
    found: discoverServices({
      containers: preview ? containers.data : undefined,
      stacks: review ? stacks.data : undefined,
      databases: review ? databases.data : undefined,
      proxy: status,
      listeners: review ? listeners.data : undefined,
    }),
    nginx: status?.nginx,
    hasProxy: status?.nginx || status?.caddy,
    loading: sources.filter(({ poll }) => poll.loading).map(({ name }) => name),
    incomplete: incomplete.map(({ name }) => name),
    retry: () => incomplete.forEach(({ poll }) => poll.refresh()),
  }
}
