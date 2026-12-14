"use client"

import Link from "next/link"
import { useParams } from "next/navigation"
import { Route } from "@/components/icons"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { get } from "@/lib/api"
import { decodeSegment } from "@/lib/route-params"
import type { ContainerDetail } from "@/lib/types"
import type { PathResult } from "@/lib/network/investigator-types"
import { Fact } from "@/components/fact-line"
import { IdentityHeader } from "@/components/identity-header"
import { PathReport } from "@/components/network/path-report"
import { Page, PageContext } from "@/components/page"
import { imageProduct } from "@/components/product-logo"
import { EmptyState, ErrorState, NeedsAdmin } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Button } from "@/components/ui/button"
import { parseBinding, type PublishedBinding } from "./published-binding"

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
  const query = { protocol: binding.protocol, family: binding.family }
  const { data, error, loading, refresh } = usePoll<PathResult>(
    (signal) =>
      get<PathResult>(
        `/docker/containers/${encodeURIComponent(container)}/published/${binding.hostPort}`,
        query,
        signal,
      ),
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
 * The path to one of a container's published ports, as a page of its own
 * (`/docker/containers/<id>/published/tcp-8080`).
 *
 * It was a sheet over the container's Ports and a stack's until 0.9.3: a
 * report layer by layer, in a drawer's width, with no address to send
 * anybody who has to open the port. It is a reading page now, with the way
 * back to the container whose port it is, as the container's page is the
 * whole page and has no rail: a container publishes a handful of ports, and
 * each is one press from its Ports table.
 */
export function PublishedPathPage() {
  const params = useParams<{ id: string; binding: string }>()
  const { can } = useAuth()
  const admin = can("system.admin")
  const id = decodeSegment(params.id)
  const binding = parseBinding(decodeSegment(params.binding))
  const detail = usePoll<ContainerDetail>(
    (signal) => get(`/docker/containers/${encodeURIComponent(id)}`, undefined, signal),
    0,
    [id],
  )
  const name = detail.data?.name?.replace(/^\//, "") || id.slice(0, 12)
  const back = { href: `/docker/containers/${encodeURIComponent(id)}`, label: name }
  const port = binding ? `${binding.hostPort}/${binding.protocol}` : decodeSegment(params.binding)
  const title = `Path to port ${port}`

  if (!admin)
    return (
      <Page>
        <PageContext back={back} title={title} />
        <NeedsAdmin
          what="the path"
          why="The path reads the host's iptables and firewall, as the connection pages do."
        />
      </Page>
    )
  if (!binding)
    return (
      <Page>
        <PageContext back={back} title={title} />
        <EmptyState
          icon={Route}
          title={`No published port named ${port || "that"}`}
          description="A path is read for a port the container publishes, by its protocol and number."
          action={
            <Link
              href={back.href}
              className="rounded-sm text-body font-medium text-brand focus-ring hover:underline"
            >
              Back to {name}
            </Link>
          }
        />
      </Page>
    )
  return (
    <Page rise>
      <PageContext back={back} title={title} />
      <IdentityHeader
        label={`About port ${port}`}
        slot="published-path-identity"
        mark={detail.data?.image ? imageProduct(detail.data.image) : undefined}
        fallback={Route}
        title={<span className="font-mono">{port}</span>}
        facts={
          <>
            <Fact>
              published by <span className="font-mono">{name}</span>
            </Fact>
            <Fact>{binding.family === "inet6" ? "IPv6" : "IPv4"}</Fact>
          </>
        }
      />
      <div className="max-w-4xl">
        <PublishedPathReport container={id} binding={binding} />
      </div>
    </Page>
  )
}
