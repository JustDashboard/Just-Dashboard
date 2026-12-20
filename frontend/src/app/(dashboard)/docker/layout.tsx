"use client"

import { usePathname } from "next/navigation"
import { get } from "@/lib/api"
import { usePoll } from "@/hooks/use-poll"
import { Page, PageContext } from "@/components/page"
import { ErrorState } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { DockerUnreachableState } from "@/components/docker/unreachable-state"
import type { DockerPing } from "@/components/docker/unreachable"

/**
 * Docker is seven pages, not one screen of tabs. The rail lists them; this
 * layout owns exactly one thing — the reachability check — because an App
 * Router layout mounts once and every sub-page then inherits "Docker is not
 * reachable" without polling for it again.
 */
export default function DockerLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const ping = usePoll((signal) => get<DockerPing>("/docker/ping", undefined, signal), 30_000)

  // The overview has its own loading, empty and failure states. Its live
  // inventory can answer before the independent diagnostic. Keep the gate
  // for direct entries to the other pages, including editors.
  if (ping.loading && pathname === "/docker") return <>{children}</>
  if (ping.loading) {
    return (
      <Page>
        <PageContext eyebrow="Server" title="Docker" />
        <LoadingPanel />
      </Page>
    )
  }

  // The question itself went unanswered: that is the dashboard's failure to
  // say, not a reading of Docker.
  if (ping.error && !ping.data) {
    return (
      <Page>
        <PageContext eyebrow="Server" title="Docker" />
        <ErrorState error={ping.error} onRetry={ping.refresh} retryable />
      </Page>
    )
  }

  if (!ping.data?.available) {
    return (
      <Page>
        <PageContext eyebrow="Server" title="Docker" />
        <DockerUnreachableState ping={ping.data ?? { available: false }} onCheck={ping.refresh} />
      </Page>
    )
  }

  return <>{children}</>
}
