"use client"

import { ArrowRight, FolderClosed, Globe, Servers, Users, type Icon } from "@/components/icons"
import { useBelow } from "@/lib/breakpoints"
import { plural } from "@/lib/format"
import { cn } from "@/lib/utils"
import type {
  Certificate,
  Listener,
  PoolMember,
  RequestSummary,
  SiteSpec,
  UpstreamPool,
  VHost,
} from "@/lib/types"
import { ProductGlyph } from "@/components/product-logo"
import { StatusDot, type DotTone } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { NumberTicker } from "@/components/ui/number-ticker"
import { WireMark } from "@/components/wire/wire"
import { ReadingLine, ReadingLines } from "@/components/reading-line"
import { RouteGlyph } from "@/components/proxy/site-marks"
import { backendOf, type Backend } from "@/components/proxy/site-backend"
import { isLeftover } from "@/components/proxy/site-details"
import { EndpointText } from "@/components/config/request-path"
import { expiryTone } from "@/components/proxy/expiry-status"
import { certificateProduct, certPathProduct } from "@/components/proxy/marks"
import { failuresText, memberCheck, memberRole } from "@/components/proxy/upstream-pools"
import {
  probeCount,
  siteFeatures,
  upstreamOwner,
  upstreamUnheard,
  visitorShares,
} from "@/components/proxy/site-overview"

/** The most servers of a pool read at the route's end; the Balancing table holds every one. */
const SHOWN_MEMBERS = 4

// The port often distinguishes two upstreams on one host. Let it take a new line.
const ROUTE_ADDRESS =
  "block truncate font-id @max-3xs/readings:wrap-anywhere @max-3xs/readings:whitespace-normal @max-3xs/readings:[&>.numeric]:inline-block"

/**
 * The way a request reaches the site, read in order down a run of lines: who
 * asked in the last hour, marked as the browser or bot that asked most; the
 * names they asked for and whose certificate answers them; the engine and
 * what the site's file switches on; and what answers at the far end — each
 * server of a pool with the check's reading of it, or the program holding the
 * socket the site points at, marked as the product it is.
 *
 * Until 0.9.22 it was drawn as a wiring picture (#721), the same steps as
 * nodes with pulses down the wires between them. What the wires said — a
 * server that refuses, a certificate in its last weeks, an engine that is
 * stopped — is each line's own colour and words now.
 */
export function SiteRoute({
  vhost,
  backend,
  spec,
  engine,
  summary,
  recorded,
  cert,
  pools,
  listeners,
  stopped,
}: {
  vhost: VHost
  backend: Backend
  spec?: SiteSpec
  engine: { product: string; name: string }
  /** The site's last hour of requests, where it keeps a record of them. */
  summary?: RequestSummary
  /** Whether the site has a request record at all. */
  recorded: boolean
  cert?: Certificate
  pools: UpstreamPool[]
  listeners?: Listener[]
  /** The engine serving it is not running. */
  stopped?: boolean
}) {
  const features = siteFeatures(vhost, spec)
  // HTTPS-only and HSTS come first. A clipped hint loses the tail of the
  // list, so the rest get a real press outside the hint's fixed height.
  const limit = useBelow("xl") ? 2 : 6
  const more = features.slice(limit)
  const targets = siteTargets(vhost, spec, pools, listeners, backend)
  return (
    <section aria-label="How a request reaches the site" data-slot="site-route">
      <ReadingLines reflow className="xl:grid-cols-1">
        <ReadingLine
          mark={<VisitorsMark product={visitorShares(summary, 1)[0]?.product} />}
          name="Visitors"
          hint={<VisitorsHint summary={summary} recorded={recorded} />}
        >
          <VisitorsTitle summary={summary} recorded={recorded} />
        </ReadingLine>
        <ReadingLine
          mark={
            <WireMark tone="logo" size="md">
              <Globe aria-hidden />
            </WireMark>
          }
          name={vhost.serverNames.length > 1 ? "Domains" : "Domain"}
          hint={<CertificateHint vhost={vhost} cert={cert} />}
        >
          <Names names={vhost.serverNames} />
        </ReadingLine>
        <ReadingLine
          mark={
            <Mark
              product={engine.product}
              fallback={Servers}
              tone={stopped ? "stopped" : vhost.enabled ? "running" : "unknown"}
            />
          }
          name="Proxy"
          hint={
            features.length > 0 ? (
              <Features words={features.slice(0, limit)} />
            ) : (
              "nothing switched on"
            )
          }
          action={
            more.length > 0 && (
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={`+${more.length} more proxy features`}
                  >
                    +{more.length}
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  aria-label="More proxy features"
                  className="w-56 text-body"
                >
                  <Features words={more} />
                </PopoverContent>
              </Popover>
            )
          }
        >
          {engine.name} <Ports listen={vhost.listen} />
        </ReadingLine>
        {targets.slice(0, SHOWN_MEMBERS).map((target) => (
          <ReadingLine
            key={target.key}
            mark={
              <Mark
                product={target.product}
                projectId={target.projectId}
                fallback={target.glyph}
                tone={target.tone}
              />
            }
            name={target.eyebrow}
            hint={target.hint}
          >
            {target.title}
          </ReadingLine>
        ))}
      </ReadingLines>
      {targets.length > SHOWN_MEMBERS && (
        <p className="mt-1 text-hint text-muted-foreground">
          and {plural(targets.length - SHOWN_MEMBERS, "more server")}, every one under Balancing
        </p>
      )}
    </section>
  )
}

/** Who asked most, marked as the browser or bot it was; nobody asking marks people. */
function VisitorsMark({ product }: { product?: string }) {
  return (
    <WireMark tone="logo" size="md">
      {product ? <ProductGlyph id={product} /> : <Users aria-hidden />}
    </WireMark>
  )
}

function VisitorsTitle({ summary, recorded }: { summary?: RequestSummary; recorded: boolean }) {
  if (!recorded) return <span className="text-muted-foreground">Not recorded</span>
  if (!summary) return <span className="text-muted-foreground">—</span>
  // The figure glides to each poll's, as a reading that moves does (§11).
  return (
    <span>
      <NumberTicker value={summary.perMinute} decimalPlaces={summary.perMinute < 10 ? 1 : 0} />{" "}
      <span className="font-normal text-muted-foreground">a minute</span>
    </span>
  )
}

function VisitorsHint({ summary, recorded }: { summary?: RequestSummary; recorded: boolean }) {
  if (!recorded) return "no access log of its own"
  if (!summary) return null
  const probes = probeCount(summary)
  const shares = visitorShares(summary)
  return (
    <>
      {plural(summary.total, "request")} in the last hour
      {shares.map(({ product, share }) => (
        <span key={product} className="ml-2.5 inline-flex items-center gap-1 align-middle">
          <ProductGlyph id={product} className="size-3" />
          <span className="numeric">{Math.round(share * 100)}%</span>
        </span>
      ))}
      {probes > 0 && <span className="text-warning"> · {plural(probes, "probe")} refused</span>}
    </>
  )
}

/** The names, the first in full and the rest counted: a list of twelve aliases is not a title. */
function Names({ names }: { names: string[] }) {
  if (names.length === 0) return <span className="text-muted-foreground">Any host</span>
  return (
    <span className={ROUTE_ADDRESS} title={names.join(", ")}>
      {names[0]}
      {names.length > 1 && <span className="text-muted-foreground"> +{names.length - 1}</span>}
    </span>
  )
}

/** Whose certificate answers the names and how much of its term is left, or that nothing does. */
function CertificateHint({ vhost, cert }: { vhost: VHost; cert?: Certificate }) {
  if (!vhost.tls) return <span className="text-warning">plain HTTP</span>
  const product = cert ? certificateProduct(cert) : certPathProduct(vhost.certPath)
  const tone = cert ? expiryTone(cert) : "default"
  return (
    <span className="inline-flex items-center gap-1.5">
      {product && <ProductGlyph id={product} className="size-3" />}
      <span
        className={cn(
          tone === "danger" && "text-destructive",
          tone === "warning" && "text-warning",
        )}
      >
        {!cert ? "TLS" : cert.expired ? "expired" : `${plural(cert.daysLeft, "day")} left`}
      </span>
    </span>
  )
}

/** The ports the site listens on, quieter than the proxy's name they stand beside. */
function Ports({ listen }: { listen: string[] }) {
  const ports = [...new Set(listen.map((l) => l.match(/(\d+)/)?.[1]).filter(Boolean))]
  if (ports.length === 0) return null
  return (
    <span className="numeric font-id text-muted-foreground">
      {ports.map((port) => `:${port}`).join(" ")}
    </span>
  )
}

/** What the site's file switches on, each word in the hue of its kind. */
function Features({ words }: { words: ReturnType<typeof siteFeatures> }) {
  return (
    <span className="inline-flex flex-wrap gap-x-2 gap-y-1">
      {words.map((word) => (
        <span key={word.label} className="whitespace-nowrap" style={{ color: word.hue }}>
          {word.label}
        </span>
      ))}
    </span>
  )
}

/** A product on its tile, and where it has one, its state in the corner as the request path marks it. */
function Mark({
  product,
  projectId,
  fallback: Fallback,
  tone,
}: {
  product?: string
  projectId?: number
  fallback: Icon
  tone?: DotTone
}) {
  const tile = (
    <WireMark tone="logo" size="md">
      <RouteGlyph product={product} projectId={projectId} fallback={<Fallback aria-hidden />} />
    </WireMark>
  )
  if (!tone) return tile
  return (
    <span className="relative flex">
      {tile}
      <span className="absolute -right-0.5 -bottom-0.5 flex size-3.5 items-center justify-center rounded-full bg-[var(--panel-ground,var(--background))]">
        <StatusDot tone={tone} />
      </span>
    </span>
  )
}

/** One thing at the route's far end, as its line reads it. */
type Target = {
  key: string
  product?: string
  projectId?: number
  glyph: Icon
  tone?: DotTone
  eyebrow: string
  title: React.ReactNode
  hint?: React.ReactNode
}

/**
 * What answers at the far end of the site: the servers of its pool as the
 * check last read them, the one address it proxies to, the directory it
 * serves, the PHP socket it hands scripts to, or where it redirects. A server
 * is marked as the program holding its socket where this host has one.
 */
function siteTargets(
  vhost: VHost,
  spec: SiteSpec | undefined,
  pools: UpstreamPool[],
  listeners: Listener[] | undefined,
  backend: Backend,
): Target[] {
  if (spec?.kind === "static") {
    return [
      {
        key: "root",
        glyph: FolderClosed,
        eyebrow: "Directory",
        title: <span className={ROUTE_ADDRESS}>{spec.root || "—"}</span>,
        hint: spec.spa ? "static files · single-page app" : "static files",
      },
    ]
  }
  if (spec?.kind === "redirect") {
    const code = spec.redirectCode ?? (spec.permanent ? 301 : 302)
    return [
      {
        key: "redirect",
        glyph: ArrowRight,
        eyebrow: "Redirects to",
        title: <EndpointText url={spec.redirectTo ?? ""} className={ROUTE_ADDRESS} />,
        hint: `${code} · ${code === 301 || code === 308 ? "permanent" : "temporary"}`,
      },
    ]
  }
  if (spec?.kind === "php") {
    return [
      {
        key: "php",
        product: "php",
        glyph: Servers,
        eyebrow: "PHP-FPM",
        title: <span className={ROUTE_ADDRESS}>{spec.phpSocket || "—"}</span>,
        hint: spec.root,
      },
    ]
  }

  const active = vhost.enabled && !vhost.broken && !isLeftover(vhost)
  const members = pools.flatMap((pool) => pool.members)
  if (members.length > 0) {
    const named = pools.find((pool) => pool.name)?.name
    return members.map((member) =>
      memberTarget(
        member,
        named,
        active ? backendOf(member.address, listeners ?? [], member.owner) : undefined,
        members.length === 1 ? backend.projectId : undefined,
      ),
    )
  }

  const upstreams = spec?.upstream ? [spec.upstream] : vhost.upstreams
  if (upstreams.length === 0) {
    return [
      {
        key: "config",
        glyph: Servers,
        eyebrow: "Upstream",
        title: <span className="text-muted-foreground">Served by its configuration</span>,
      },
    ]
  }
  return upstreams.map((upstream) => {
    const owner = upstreamOwner(upstream, vhost.name, listeners)
    const mark = !active
      ? undefined
      : upstreams.length === 1 && backend.kind === "app" && upstream === vhost.upstreams[0]
        ? backend
        : backendOf(upstream, listeners ?? [])
    const unheard = !owner && upstreamUnheard(upstream, listeners)
    const port = upstream.match(/:(\d+)/)?.[1]
    return {
      key: upstream,
      product: mark?.product,
      projectId: mark?.projectId,
      glyph: Servers,
      tone: unheard ? "unknown" : owner ? "running" : undefined,
      eyebrow: "Upstream",
      title: <EndpointText url={upstream} className={ROUTE_ADDRESS} />,
      hint: unheard ? (
        <span className="text-muted-foreground">No local listener seen on :{port}</span>
      ) : owner ? (
        <span className="block truncate">
          {owner.name}
          {owner.pid ? <span className="numeric"> · pid {owner.pid}</span> : null}
        </span>
      ) : undefined,
    }
  })
}

function memberTarget(
  member: PoolMember,
  pool: string | undefined,
  owner: Pick<Backend, "product" | "projectId"> | undefined,
  projectId?: number,
): Target {
  const check = memberCheck(member)
  const failures = failuresText(member)
  return {
    key: member.address,
    product: owner?.product,
    projectId: owner?.projectId ?? projectId,
    glyph: Servers,
    tone: check.tone,
    eyebrow: pool ? `Pool · ${pool}` : "Upstream",
    title: (
      <span className="flex min-w-0 items-baseline gap-2 @max-3xs/readings:flex-wrap @max-3xs/readings:gap-y-0">
        <EndpointText url={member.address} className={ROUTE_ADDRESS} />
        <span
          className={cn(
            "shrink-0 text-hint font-normal",
            check.tone === "danger" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {check.label}
        </span>
      </span>
    ),
    hint: (
      <span className="block truncate">
        {memberRole(member)}
        {failures && <span className="text-destructive"> · {failures}</span>}
      </span>
    ),
  }
}
