"use client"

import Link from "@/components/link"
import { Connection, Globe, LockClosed, LockOpen, ShieldCheck, type Icon } from "@/components/icons"
import { cn } from "@/lib/utils"
import type { ChainKind, ChainNode, ChainTone } from "@/lib/tls/chain"
import { ProductGlyph, hasProductLogo } from "@/components/product-logo"
import { StatusDot, type DotTone } from "@/components/status-dot"
import { WireHost, WireMark } from "@/components/wire/wire"
import { ReadingLine, ReadingLines } from "@/components/reading-line"
import { sitePath } from "@/components/proxy/site-verbs"

const GLYPH: Partial<Record<ChainKind, Icon>> = {
  domain: Globe,
  name: Globe,
  port: Connection,
  handshake: LockClosed,
  leaf: LockClosed,
  intermediate: ShieldCheck,
  root: ShieldCheck,
  proxy: Connection,
}

const DOT: Record<ChainTone, DotTone> = {
  success: "running",
  warning: "warning",
  danger: "danger",
  neutral: "unknown",
}

/**
 * What the scan met on its way to the name, read in order as a run of lines:
 * this server as the visitor, the name and the address it reached, whatever
 * answered the handshake, the certificate it sent, the intermediate and the
 * root a verifier ended on — each step on a tile in its verdict's colour, a
 * product as itself with its verdict in the corner.
 *
 * Until 0.9.22 the steps were drawn as a wiring picture with a pulse down the
 * lines between them while a scan was in flight (#721). A failed scan is the
 * same run cut short: the name, the port and the handshake, the step that
 * failed in red. Before anything is asked every step stands unjudged, so the
 * run is in its place, at its height, from the first frame.
 *
 * `products` marks a step as the product it is — nginx where nginx answered,
 * Let's Encrypt where it signed. `extra` sets something at a step's end: the
 * leaf's term as a meter.
 */
export function TLSChain({
  nodes,
  products = {},
  extra = {},
  label = "How the scan reached it",
}: {
  nodes: ChainNode[]
  products?: Partial<Record<string, string>>
  extra?: Partial<Record<string, React.ReactNode>>
  label?: string
}) {
  return (
    <section aria-label={label} data-slot="tls-chain" className="min-w-0">
      <ReadingLines role="list">
        {nodes.map((node) => (
          <ChainStep
            key={node.key}
            node={node}
            product={products[node.key]}
            extra={extra[node.key]}
          />
        ))}
      </ReadingLines>
    </section>
  )
}

/** One step: its tile, what it is, its name and one line about it. */
function ChainStep({
  node,
  product,
  extra,
}: {
  node: ChainNode
  product?: string
  extra?: React.ReactNode
}) {
  return (
    <div role="listitem" data-slot="chain-node" data-tone={node.tone} className="min-w-0">
      <ReadingLine
        mark={<StepMark node={node} product={product} />}
        name={node.eyebrow}
        hint={
          node.hint && (
            <span
              title={node.hint}
              className={cn(
                node.tone === "warning" && "text-warning",
                node.tone === "danger" && "text-destructive",
              )}
            >
              {node.hint}
            </span>
          )
        }
        meter={
          extra !== undefined ? (
            <span className="flex h-full items-center">{extra}</span>
          ) : undefined
        }
      >
        <span
          data-slot="chain-title"
          title={node.title}
          className={cn(
            node.mono && "font-id",
            node.tone === "neutral" && node.title === "—" && "text-muted-foreground",
          )}
        >
          {node.site ? (
            <Link
              href={sitePath(node.site)}
              className="relative rounded-sm underline-offset-4 focus-ring hover:underline"
            >
              {node.title}
            </Link>
          ) : (
            node.title
          )}
        </span>
      </ReadingLine>
    </div>
  )
}

/**
 * The step's tile: this server as the rack the dashboard marks it with; a
 * product as itself on its own tile with its verdict in the corner; anything
 * else its glyph on its verdict's tint.
 */
function StepMark({ node, product }: { node: ChainNode; product?: string }) {
  if (node.kind === "visitor") return <WireHost size="md" />
  if (product && hasProductLogo(product))
    return (
      <span className="relative flex">
        <WireMark tone="logo" size="md">
          <ProductGlyph id={product} />
        </WireMark>
        <span className="absolute -right-0.5 -bottom-0.5 flex size-3.5 items-center justify-center rounded-full bg-[var(--panel-ground,var(--background))]">
          <StatusDot tone={DOT[node.tone]} />
        </span>
      </span>
    )
  const Glyph =
    node.kind === "handshake" && node.tone === "danger" ? LockOpen : (GLYPH[node.kind] ?? Globe)
  return (
    <WireMark tone={node.tone === "neutral" ? "neutral" : node.tone} size="md">
      <Glyph aria-hidden />
    </WireMark>
  )
}
