"use client"

import { useMemo } from "react"
import { Globe, LockClosed, LockOpen, Servers } from "@/components/icons"
import type { DNSView } from "@/lib/types"
import { cn } from "@/lib/utils"
import { ProductGlyph } from "@/components/product-logo"
import { WireHost, WireMark, WireNode } from "@/components/wire/wire"
import { ReadingLine, ReadingLines } from "@/components/reading-line"
import {
  MOST_UPSTREAMS,
  groupUpstreams,
  identify,
  port53Of,
  type DNSShape,
  type Upstream,
} from "@/components/network/dns/reading"
import { Bar, GhostMark } from "@/components/network/dns/ghost"
import { splitServer, type Encryption } from "@/components/network/dns/resolvers"

const POLICY: Record<Encryption, string> = {
  required: "DoT required",
  opportunistic: "opportunistic DoT",
  plain: "classic DNS",
}

/**
 * The configured DoT policy, which is separate from a fresh native transport
 * measurement: the measurement is with the certificates further down.
 */
export function EncryptionNote({
  encryption,
  className,
}: {
  encryption: Encryption
  className?: string
}) {
  const Lock = encryption === "plain" ? LockOpen : LockClosed
  const policy = POLICY[encryption]
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1",
        encryption === "plain" && "text-warning",
        className,
      )}
    >
      <Lock aria-hidden className="size-3 shrink-0" />
      <span>Configured {policy}</span>
    </span>
  )
}

/**
 * One line of a node's detail. What stands on it is set on the line's top
 * edge: a mono address or a lock beside words of the body face sat on another
 * baseline and made that line two pixels taller than its neighbours, so no
 * two nodes were one height.
 */
const LINE = "block truncate [&>*]:align-top"

/** Where an upstream with no provider's name comes from, in place of repeating its address. */
function origin(up: Upstream) {
  if (up.scope === "resolv.conf") return "listed in resolv.conf"
  if (up.scope === "global") return up.fallback ? "fallback server" : "global server"
  return `handed out on ${up.scope}`
}

/**
 * How a name gets resolved on this server, said as lines (#721; a wiring
 * picture of the chain until 0.9.22): what programs ask, as resolv.conf
 * names it, then every upstream the stub can send a name to — each as the
 * provider it is, its scope and routing domains, which one resolved says is
 * in use, its address and whether the path to it is encrypted. A fallback
 * that only answers when the rest are down says so. The resolver itself, its
 * stub address and its cache share are the identity line's.
 *
 * While the first read is out the lines stand at the count they had last time
 * (`shape`), so nothing under them moves when the read lands.
 */
export function ResolverChain({
  view,
  asking,
  shape,
}: {
  /** Undefined while the first read is out. */
  view?: DNSView
  /** The lookup count rose over the last interval. */
  asking: boolean
  shape: DNSShape
}) {
  const upstreams = useMemo(() => view && groupUpstreams(view), [view])
  const global = upstreams?.global.map((group) => group.length) ?? shape.globalGroups ?? []
  const total = upstreams?.total ?? shape.upstreams
  const hidden = Math.max(0, total - MOST_UPSTREAMS)
  const other = Math.min(total, MOST_UPSTREAMS) - global.reduce((sum, n) => sum + n, 0)
  const resolvConf = view?.resolvConf
  return (
    <div data-slot="dns-chain" data-loading={view ? undefined : ""} aria-busy={!view || undefined}>
      <ReadingLines>
        <ReadingLine
          mark={<WireHost size="sm" />}
          name={
            <>
              Programs on this server
              {asking && <span className="text-brand">· asking</span>}
            </>
          }
          hint={
            !resolvConf ? (
              <Bar className="w-28" />
            ) : resolvConf.search.length > 0 ? (
              <>
                search <span className="font-mono">{resolvConf.search.join(" ")}</span>
              </>
            ) : (
              "no search domain"
            )
          }
        >
          {!resolvConf ? (
            <Bar className="w-24" />
          ) : (
            <>
              ask{" "}
              <span className="font-mono">
                {resolvConf.nameservers.slice(0, 2).join(", ") || "nothing"}
              </span>
            </>
          )}
        </ReadingLine>
      </ReadingLines>
      <section aria-label="Upstream servers" className="mt-2 min-w-0">
        {view && total === 0 ? (
          <p className="px-0 py-3 text-body text-muted-foreground">
            No upstream is configured, so nothing here can answer a lookup.
          </p>
        ) : (
          <>
            {global.map((count, index) => {
              const group = upstreams?.global[index]
              const mode = group?.[0].encryption
              return (
                <div key={mode ?? index} role="group" aria-label="Global DNS servers">
                  <div className="flex h-7 items-center gap-3 text-hint text-muted-foreground">
                    <span className="font-medium text-foreground">Global</span>
                    {mode ? <EncryptionNote encryption={mode} /> : <Bar className="w-32" />}
                  </div>
                  <UpstreamList view={view} servers={group} count={count} grouped />
                </div>
              )
            })}
            {other > 0 && <UpstreamList view={view} servers={upstreams?.other} count={other} />}
            {hidden > 0 && (
              <p className="py-3 text-hint text-muted-foreground">
                {view ? `and ${hidden} more upstreams` : <Bar className="w-32" />}
              </p>
            )}
          </>
        )}
      </section>
    </div>
  )
}

function UpstreamList({
  view,
  servers,
  count,
  grouped,
}: {
  view?: DNSView
  servers?: Upstream[]
  count: number
  grouped?: boolean
}) {
  return (
    <ReadingLines role="list" className="grid-cols-1">
      {Array.from({ length: count }, (_, i) => {
        const up = servers?.[i]
        return (
          <div role="listitem" className="min-w-0" key={up?.id ?? i}>
            {up && view ? (
              <UpstreamLine up={up} view={view} grouped={grouped} />
            ) : (
              <WaitingUpstream />
            )}
          </div>
        )
      })}
    </ReadingLines>
  )
}

function UpstreamLine({ up, view, grouped }: { up: Upstream; view: DNSView; grouped?: boolean }) {
  const identity = identify(up, view)
  const { address, tlsName } = splitServer(up.server)
  const scope = grouped
    ? identity.bare
      ? "Server"
      : identity.name
    : up.fallback
      ? "fallback"
      : up.scope
  const domains = up.domains.length > 0 ? ` · ${up.domains.slice(0, 2).join(" ")}` : ""
  const detail = identity.detail ? ` · ${identity.detail}` : ""
  return (
    <ReadingLine
      mark={
        <WireMark tone={up.current ? "logo" : "neutral"} size="md">
          {identity.product ? <ProductGlyph id={identity.product} /> : <Globe aria-hidden />}
        </WireMark>
      }
      name={
        <span className={cn("flex min-w-0", up.current && "text-brand")}>
          <span className="truncate">
            {scope}
            {domains}
          </span>
          {up.current && <span className="shrink-0 whitespace-pre"> · in use</span>}
        </span>
      }
      hint={
        grouped ? (
          <span className={LINE}>
            {tlsName && <span className="font-mono">#{tlsName}</span>}
            {tlsName && identity.detail && " · "}
            {identity.detail}
          </span>
        ) : (
          <span className={LINE}>
            {!identity.bare || tlsName ? (
              <span className="font-mono">
                {address}
                {tlsName && <span className="text-faint">#{tlsName}</span>}
              </span>
            ) : (
              origin(up)
            )}
            {" · "}
            {identity.tunnel ? "inside the tailnet" : <EncryptionNote encryption={up.encryption} />}
            {detail}
          </span>
        )
      }
    >
      {grouped || identity.bare ? <span className="font-mono">{address}</span> : identity.name}
    </ReadingLine>
  )
}

/** An upstream not read yet, at a line's own height. */
function WaitingUpstream() {
  return (
    <ReadingLine
      mark={<GhostMark size="md" />}
      name={<Bar className="w-14" />}
      hint={<Bar className="w-32" />}
    >
      <Bar className="w-24" />
    </ReadingLine>
  )
}

/**
 * What listens on port 53 of this host, each as the program it is: the stub, and any DNS server or
 * ad-blocker other machines and containers can ask. Whether this host sends its own lookups to one
 * is decided by the upstreams above, where the same address shows as its mark. An ad-blocker the
 * page found takes its own mark and says so; one that is installed but not answering is drawn with
 * what is missing.
 *
 * Every node stands on four lines, so a grid of them is level whichever of
 * them is an ad-blocker.
 */
export function Port53({ view, shape }: { view?: DNSView; shape: DNSShape }) {
  const nodes = useMemo(() => (view ? port53Of(view) : undefined), [view])
  const grid = "grid gap-x-8 gap-y-5 sm:grid-cols-2 xl:grid-cols-3"
  if (!nodes) {
    return (
      <ul aria-hidden className={grid}>
        {Array.from({ length: Math.max(shape.port53, 1) }, (_, i) => (
          <li key={i} className="min-w-0">
            <WireNode
              mark={<GhostMark size="md" />}
              eyebrow={<Bar className="w-28" />}
              title={<Bar className="w-24" />}
              hint={
                <>
                  <span className="block">
                    <Bar className="w-32" />
                  </span>
                  <span className="block">
                    <Bar className="w-16" />
                  </span>
                </>
              }
            />
          </li>
        ))}
      </ul>
    )
  }
  if (nodes.length === 0) {
    return (
      <p className="text-body text-muted-foreground">
        Nothing is listening on port 53: this server answers no one else&rsquo;s lookups.
      </p>
    )
  }
  return (
    <ul className={grid}>
      {nodes.map((node) => (
        <li key={node.id} className="min-w-0">
          <WireNode
            mark={
              <WireMark tone={node.silent ? "neutral" : "logo"} shape="square" size="md">
                {node.product ? <ProductGlyph id={node.product} /> : <Servers aria-hidden />}
              </WireMark>
            }
            eyebrow={
              <span className="align-top font-mono normal-case">
                {node.address
                  ? `${node.address}:53 · ${node.protocols.join(" ")}`
                  : "not on port 53"}
              </span>
            }
            title={node.title}
            hint={
              <>
                <span className={LINE}>{node.detail}</span>
                <span className={LINE}>
                  {node.blocker && (node.silent ? "ad-blocker, not answering" : "ad-blocker")}
                  {node.open && (
                    <span className="text-warning">{node.blocker ? " · " : ""}every interface</span>
                  )}
                  {!node.blocker && !node.open && (node.loopback ? "loopback only" : "one address")}
                </span>
              </>
            }
          />
        </li>
      ))}
    </ul>
  )
}
