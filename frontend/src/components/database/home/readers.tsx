"use client"

import { useMemo } from "react"
import { Box, CloudUpload, Globe, Servers } from "@/components/icons"
import type { DbTopoEdge, DbTopoNode, DbTopology } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { ProductGlyph, hasProductLogo } from "@/components/product-logo"
import { ProjectFavicon } from "@/components/project-mark"
import { RankList, RankSkeleton, type RankItem } from "@/components/rank-list"
import { Status, type Verdict } from "@/components/status-dot"
import { ErrorState } from "@/components/state"
import { describeEdge, edgeRank } from "@/components/database/fleet/fleet"
import { Block } from "@/components/database/home/blocks"
import { read } from "@/components/database/home/read"
import { useDatabase } from "@/components/database/shell/database-context"
import { DATABASES_MAP_HREF } from "@/components/database/shell/routes"
import { staleOf } from "@/components/database/kit/read"

/** How many readers the block lists; the count and the map hold the rest. */
const SHOWN = 5

/**
 * What reads the database: each deployment, container or machine linked to it
 * or seen connected, worst link first, with how it reaches it. Nothing else on
 * the home says this; the map draws every database's readers at once.
 *
 * While the list is read it stands as tall as the summary's count says it
 * will be, so the blocks under it do not move when it lands.
 */
export function ReadBy() {
  const { id, summary } = useDatabase()
  const topology = usePoll(
    (signal) =>
      read<DbTopology>(
        `/databases/${id}/consumers`,
        (answer) => Array.isArray(answer.nodes) && Array.isArray(answer.edges),
        undefined,
        signal,
      ),
    45_000,
    [id],
  )
  const readers = useMemo(() => readersOf(topology.data, id), [topology.data, id])
  const items = useMemo<RankItem[]>(
    () =>
      readers.slice(0, SHOWN).map(({ node, edge }) => {
        const wrong = edgeRank(edge.status) >= 2
        return {
          key: node.id,
          label: node.name,
          mono: false,
          mark: <ReaderGlyph node={node} />,
          hint: [kindOf(node), describeEdge(edge)].filter(Boolean).join(" · "),
          value: wrong ? (
            <Status
              verdict={readerVerdict(edge.status, node.status)}
              label={readerWord(edge.status)}
            />
          ) : (
            ""
          ),
          href: node.href,
          title: node.href ? `Open ${node.name}` : undefined,
        }
      }),
    [readers],
  )

  return (
    <Block
      title="Read by"
      count={topology.data && readers.length > 0 ? readers.length.toLocaleString() : undefined}
      stale={staleOf(topology)}
      link={{ href: DATABASES_MAP_HREF, label: "Map" }}
    >
      {topology.error && !topology.data ? (
        <ErrorState what="what uses it" error={topology.error} onRetry={topology.refresh} />
      ) : !topology.data ? (
        <RankSkeleton wrapHint rows={Math.min(Math.max(summary?.consumers ?? 1, 1), SHOWN)} />
      ) : (
        <RankList
          wrapHint
          items={items}
          emptyLabel="Nothing reads it yet: link it to a deployment, or hand an application its address from Connect."
        />
      )}
    </Block>
  )
}

/** A reader with how it reaches the database. */
type Reader = { node: DbTopoNode; edge: DbTopoEdge }

/** Worst link first, then the busiest; the database itself is not one of its readers. */
function readersOf(data: DbTopology | undefined, id: number): Reader[] {
  if (!data) return []
  const nodes = new Map(data.nodes.map((node) => [node.id, node]))
  return data.edges
    .flatMap((edge) => {
      const other = nodes.get(edge.from)?.connId === id ? edge.to : edge.from
      const node = nodes.get(other)
      return node && node.connId !== id ? [{ node, edge }] : []
    })
    .sort(
      (a, b) =>
        edgeRank(b.edge.status) - edgeRank(a.edge.status) ||
        b.edge.sessions - a.edge.sessions ||
        a.node.name.localeCompare(b.node.name),
    )
}

/** A reader as itself: its project's icon, the product it runs, or its kind. */
function ReaderGlyph({ node }: { node: DbTopoNode }) {
  if (node.kind === "host") return <Servers aria-hidden className="size-3.5" />
  const product = node.product && hasProductLogo(node.product) ? node.product : undefined
  const Kind = node.kind === "deployment" ? CloudUpload : node.kind === "container" ? Box : Globe
  return (
    <ProjectFavicon
      projectId={node.projectId}
      className="size-3.5"
      fallback={product ? <ProductGlyph id={product} /> : <Kind aria-hidden className="size-3.5" />}
    />
  )
}

/**
 * What a reader is, and the environment or role the map knows it by — but not
 * a second time: the map names a container's detail "container".
 */
function kindOf(node: DbTopoNode): string {
  const kind =
    node.kind === "deployment"
      ? "Deployment"
      : node.kind === "container"
        ? "Container"
        : node.kind === "host"
          ? "Processes here"
          : node.kind === "remote"
            ? "Another machine"
            : ""
  const detail = node.kind === "host" ? undefined : node.detail
  return detail && detail.toLowerCase() !== kind.toLowerCase() ? `${kind} · ${detail}` : kind
}

function readerVerdict(worst: string, status: string | undefined): Verdict {
  if (edgeRank(worst) >= 3 || status === "exited" || status === "dead") return "critical"
  return "warning"
}

function readerWord(worst: string): string {
  return edgeRank(worst) >= 3 ? "link broken" : "link stale"
}
