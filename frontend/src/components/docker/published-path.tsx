"use client"

import { useState } from "react"
import Link from "@/components/link"
import { useParams } from "next/navigation"
import { RefreshClockwise, Route } from "@/components/icons"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { ApiError, get } from "@/lib/api"
import { decodeSegment } from "@/lib/route-params"
import type { ContainerDetail } from "@/lib/types"
import type { PathResult } from "@/lib/network/investigator-types"
import { Fact } from "@/components/fact-line"
import { IdentityHeader } from "@/components/identity-header"
import { PathReport } from "@/components/network/path-report"
import { DetailPage } from "@/components/detail-page"
import { StaleNotice } from "@/components/stale"
import { Status } from "@/components/status-dot"
import { Page, PageContext, PageState } from "@/components/page"
import { imageProduct } from "@/components/product-logo"
import { EmptyState, ErrorState, NeedsAdmin } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Button } from "@/components/ui/button"
import {
  matchingPublications,
  parseBinding,
  publishedPathHref,
  type PublishedBinding,
} from "./published-binding"
import { PublishedEvidence } from "./published-evidence"

function readPath(container: string, binding: PublishedBinding, signal: AbortSignal) {
  return get<PathResult>(
    `/docker/containers/${encodeURIComponent(container)}/published/${binding.hostPort}`,
    { protocol: binding.protocol, family: binding.family },
    signal,
  )
}

/**
 * The inbound path to one published port — Docker's publication and NAT,
 * DOCKER-USER, the forwarded leg's firewall, the dashboard's gateway, the
 * proxy, provider policy and retained external measurements — read when
 * asked. It sends nothing to the port.
 */
export function PublishedPathReport({
  container,
  binding,
}: {
  container: string
  binding: PublishedBinding
}) {
  const { data, error, loading, refresh } = usePoll(
    (signal) => readPath(container, binding, signal),
    0,
    [container, binding.hostPort, binding.protocol, binding.family],
  )
  if (loading && !data) return <LoadingRows rows={3} />
  return (
    <div className="space-y-4">
      {error && <ErrorState error={error} onRetry={refresh} />}
      {data && (
        <>
          <PathReport result={data} />
          <Button size="xs" variant="outline" onClick={refresh}>
            Read the path again
          </Button>
        </>
      )}
    </div>
  )
}

/**
 * A trace has its own address under the container. The proxy's socket view
 * embeds PublishedPathReport instead, since a NAT-only binding has no socket.
 */
export function PublishedPathPage() {
  const params = useParams<{ id: string; binding: string }>()
  const { can } = useAuth()
  const id = decodeSegment(params.id)
  const segment = decodeSegment(params.binding)
  const binding = parseBinding(segment)
  const back = { href: `/docker/containers/${encodeURIComponent(id)}`, label: id.slice(0, 12) }

  if (!can("system.admin"))
    return (
      <Page>
        <PageContext back={back} title="Port trace" />
        <NeedsAdmin
          what="Port tracing"
          why="This trace reads Docker and firewall rules on the server."
        />
      </Page>
    )
  if (!binding)
    return (
      <Page>
        <PageContext back={back} title="Port trace" />
        <EmptyState
          icon={Route}
          title="Invalid port trace"
          description="Choose a published TCP or UDP port on the container."
          action={
            <Button asChild size="sm">
              <Link href={back.href}>Container</Link>
            </Button>
          }
        />
      </Page>
    )
  return <PortTrace key={back.href + "/" + segment} id={id} binding={binding} />
}

async function readTrace(id: string, binding: PublishedBinding, signal: AbortSignal) {
  const { name, image, exposure } = await get<ContainerDetail>(
    `/docker/containers/${encodeURIComponent(id)}`,
    undefined,
    signal,
  )
  const matches = matchingPublications(exposure, binding)
  // The endpoint takes no host IP. Never present the first of two matches
  // as the one the operator followed, even for a saved deep link.
  if (matches.length !== 1) return { name, image, ambiguous: matches.length > 1 }
  const result = await readPath(id, binding, signal)
  return { name, image, publication: matches[0], result }
}

function PortTrace({ id, binding }: { id: string; binding: PublishedBinding }) {
  const [refreshing, setRefreshing] = useState(false)
  // Refresh the mapping and its evidence together. If either read fails,
  // keep the last complete pair with its original collection time.
  const { data, error, loading, refresh, lastSuccess } = usePoll(
    async (signal) => {
      try {
        return await readTrace(id, binding, signal)
      } finally {
        if (!signal.aborted) setRefreshing(false)
      }
    },
    0,
    [id, binding.hostPort, binding.protocol, binding.family],
  )
  const again = () => {
    if (loading || refreshing) return
    setRefreshing(true)
    refresh()
  }
  const name = data?.name?.replace(/^\//, "") || id.slice(0, 12)
  const port = `${binding.hostPort}/${binding.protocol}`
  const family = binding.family === "inet6" ? "IPv6" : "IPv4"
  const title = `Path to port ${port}`
  const missing = error instanceof ApiError && error.status === 404
  const gone = missing && error.code !== "not_published"
  const back = gone
    ? { href: "/docker/containers", label: "Containers" }
    : { href: `/docker/containers/${encodeURIComponent(id)}`, label: name }

  if (missing || (data && !data.publication)) {
    const ambiguous = data?.ambiguous
    return (
      <Page>
        <PageContext back={back} title={title} />
        <EmptyState
          icon={Route}
          title={
            gone
              ? `No container ${id.slice(0, 12)}`
              : ambiguous
                ? `Multiple bindings for ${port}`
                : `${name} does not publish ${port} on ${family}`
          }
          description={
            gone
              ? "It was removed, or the link names one this server never had."
              : ambiguous
                ? "This trace cannot distinguish multiple host addresses in the same family."
                : "The port may have changed or the container may have stopped."
          }
          action={
            <Button asChild size="sm">
              <Link href={back.href}>{gone ? "Back to the containers" : "Back to container"}</Link>
            </Button>
          }
        />
      </Page>
    )
  }
  if (error && !data) return <PageState title={title} back={back} error={error} onRetry={again} />

  const publication = data?.publication
  return (
    <DetailPage
      name="port trace"
      stateKey={publishedPathHref(id, binding)}
      back={back}
      title={title}
      refresh={again}
      identity={
        <IdentityHeader
          label={`About port ${port}`}
          slot="published-path-identity"
          loading={loading && !data}
          oneLine
          mark={data?.image ? imageProduct(data.image) : undefined}
          fallback={Route}
          title={<span className="font-id">{port}</span>}
          state={
            publication ? (
              <Status
                tone={publication.scope === "all" ? "warning" : "notice"}
                label={publication.label}
              />
            ) : (
              true
            )
          }
          facts={
            <>
              <Fact>{family}</Fact>
              <Fact mono>{name}</Fact>
            </>
          }
          command={
            <Button size="sm" onClick={again} disabled={loading} pending={refreshing}>
              <RefreshClockwise /> Refresh
            </Button>
          }
        />
      }
    >
      <StaleNotice reading="port trace" error={error} refresh={again} lastSuccess={lastSuccess} />
      <PublishedEvidence result={data?.result} publication={publication} />
    </DetailPage>
  )
}
