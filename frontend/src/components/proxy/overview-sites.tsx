"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { ArrowRight, Globe } from "@/components/icons"
import type { Certificate, Listener, SiteTrafficReading, UpstreamReport, VHost } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useViewState } from "@/lib/view-state"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { EmptyState, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { TEXT_TONE } from "@/components/tone"
import { Button } from "@/components/ui/button"
import { siteBackend } from "@/components/proxy/site-backend"
import {
  SITES_SHOWN,
  cardAnswering,
  cardKind,
  siteEncryption,
  siteHour,
  siteStanding,
  siteTarget,
  worstFirst,
  type CardReading,
} from "@/components/proxy/site-card"
import { siteKind, siteTitle } from "@/components/proxy/site-details"
import { siteCert, siteDestination } from "@/components/proxy/site-filters"
import { RouteMark } from "@/components/proxy/site-marks"
import { byUrgency } from "@/components/proxy/site-order"
import { upstreamsOf } from "@/components/proxy/upstream-health"

const READING_TONE = { warning: "text-warning", danger: "text-destructive" } as const

/**
 * The sites the proxy answers for, as cards you open: what the page is
 * opened to see, so it is the first thing under the engine's line. Each card
 * is the site as what its visitors reach, its name over who writes it and
 * where its requests go, then three readings that stand in one line down the
 * list: whether it is serving, how it is encrypted, what it carried this
 * hour. What fails leads (`worstFirst`).
 *
 * A picture of the same sites wired through the engine stood above this
 * list, with a chart and three bars under it, and the list came fourth: the
 * operator found the picture bad and the rest "fancy", and asked for what
 * matters first (11 Dec 2026). The cards had six readings each as wide as
 * its words and an arrow at the end; the arrow went at the same word.
 *
 * It waits as the number of cards it drew last time, so the sections under
 * it stay where they are when the sites land.
 */
export function OverviewSites({
  nginx,
  admin,
  stopped,
  sites,
  loading,
  error,
  onRetry,
  certificates,
  listeners,
  upstreams,
  upstreamState,
  sortAfter,
  traffic,
  actions,
}: {
  /** nginx is on this host, so a site can be added from here. */
  nginx: boolean
  admin: boolean
  /** The engine is not running: nothing is served whatever the files say. */
  stopped: boolean
  sites?: VHost[]
  loading: boolean
  error?: Error
  onRetry: () => void
  certificates?: Certificate[]
  listeners?: Listener[]
  upstreams?: UpstreamReport
  upstreamState?: "Checking" | "Unknown"
  sortAfter?: number
  /** Each site's last hour, by the site's name. */
  traffic: Map<string, SiteTrafficReading>
  /** The section's verb, on its title line. */
  actions?: React.ReactNode
}) {
  const cards = useMemo(
    () =>
      worstFirst(
        [...(sites ?? [])].sort(byUrgency).map((vhost) => {
          const backend = siteBackend(vhost, listeners ?? [], upstreams)
          const targets = upstreamsOf(upstreams, vhost.path)
          return {
            key: `${vhost.kind}:${vhost.layout ?? ""}:${vhost.name}:${vhost.path}`,
            vhost,
            backend,
            standing: siteStanding(vhost, targets, {
              stopped,
              backend: backend.kind,
              upstreamState,
            }),
          }
        }),
      ),
    [sites, listeners, upstreams, stopped, upstreamState],
  )
  // Keep the first visible targets in place as the answers change. A
  // removed site leaves its spot to the most urgent one outside the list.
  const [order, setOrder] = useState<{ keys: string[]; request: typeof sortAfter }>()
  const reorder = sortAfter !== undefined && sortAfter !== order?.request && Boolean(upstreams)
  const shown = useMemo(() => {
    if (!order || reorder) return cards.slice(0, SITES_SHOWN)
    const remaining = new Map(cards.map((card) => [card.key, card]))
    const pinned = order.keys.flatMap((key) => {
      const card = remaining.get(key)
      if (!card) return []
      remaining.delete(key)
      return [card]
    })
    return [...pinned, ...remaining.values()].slice(0, SITES_SHOWN)
  }, [cards, order, reorder])
  if (
    !loading &&
    !error &&
    (!order ||
      order.keys.length !== shown.length ||
      order.keys.some((key, index) => shown[index]?.key !== key) ||
      reorder)
  ) {
    setOrder({ keys: shown.map((card) => card.key), request: sortAfter })
  }
  const total = cards.length

  // The note for no sites stands in a taller box of its own; one card is the
  // least the list waits as.
  const [waiting, rememberWaiting] = useViewState("proxy.overview.sites.rows", 3)
  const landed = Math.max(1, shown.length)
  useEffect(() => {
    if (sites && waiting !== landed) rememberWaiting(landed)
  }, [sites, waiting, landed, rememberWaiting])

  return (
    // A container of its own, so a card's readings are drawn as far as the
    // column it stands in has room for them.
    <Panel plain aria-label="Sites" className="@container">
      <PanelHeader
        title="Sites"
        // A control's height before the upstream check answers, so the cards
        // do not step down when the button lands.
        className="[&>div:last-child]:min-h-7"
        count={total > shown.length && `${shown.length} of ${total}`}
        actions={total > 0 && actions}
        link={total > 0 ? { href: "/proxy/sites", label: "All sites" } : undefined}
      />
      <PanelBody flush>
        {loading ? (
          <ChoiceListSkeleton
            // Once the sites have landed and only the upstream check is
            // awaited, the ghosts are as many as the cards will be.
            rows={sites ? Math.max(1, Math.min(sites.length, SITES_SHOWN)) : waiting}
            mark="md"
            lines={2}
            className="pt-3"
          />
        ) : error ? (
          <ErrorState error={error} onRetry={onRetry} className="mt-3" />
        ) : total === 0 ? (
          <EmptyState
            icon={Globe}
            title="Nothing configured yet"
            description={
              nginx
                ? "Add a site to put a domain in front of an app, a container or a folder on this machine."
                : "No nginx sites, Caddyfile or shared Caddy ingress was found on this host."
            }
            action={
              admin &&
              nginx && (
                <Button asChild size="sm">
                  <Link href="/proxy/sites">
                    Add a site <ArrowRight />
                  </Link>
                </Button>
              )
            }
            className="mt-3"
          />
        ) : (
          <ChoiceList aria-label="Sites" className="animate-rise pt-3">
            {shown.map(({ key, vhost, backend, standing }) => (
              <SiteCard
                key={key}
                vhost={vhost}
                backend={backend}
                standing={standing}
                encryption={siteEncryption(vhost, siteCert(vhost, certificates))}
                hour={siteHour(traffic.get(vhost.name))}
              />
            ))}
          </ChoiceList>
        )}
      </PanelBody>
    </Panel>
  )
}

/**
 * One reading of a card: its word on a row of 20px and its evidence under it
 * at 16, so the column is as tall as the name over its line and every card
 * is one height, with a reading or without.
 */
function Reading({
  slot,
  reading,
  word,
  className,
}: {
  slot: string
  reading?: CardReading
  /** The word drawn in place of the plain one: a state with its dot. */
  word?: React.ReactNode
  className?: string
}) {
  const tone = reading?.tone ? READING_TONE[reading.tone] : undefined
  return (
    <span data-site-reading={slot} className={cn("min-w-0", className)}>
      <span className="flex h-5 items-center">
        {word ?? (
          <span className={cn("numeric truncate text-body", !reading && "text-muted-foreground")}>
            {reading?.word ?? "—"}
          </span>
        )}
      </span>
      <span
        className={cn(
          "numeric block truncate text-hint leading-4",
          tone ?? "text-muted-foreground",
        )}
        title={reading?.detail}
      >
        {reading?.detail || " "}
      </span>
    </span>
  )
}

/**
 * One site: what its visitors reach with the engine in the tile's corner,
 * its name over who writes it and where its requests go, then its state, its
 * encryption and its hour. Each reading is a column of its own width, so
 * they line up from card to card; the hour goes first as the column narrows,
 * then the encryption, and on a phone the state is the line under the name,
 * as a container's card says it.
 */
function SiteCard({
  vhost,
  backend,
  standing,
  encryption,
  hour,
}: {
  vhost: VHost
  backend: ReturnType<typeof siteBackend>
  standing: ReturnType<typeof siteStanding>
  encryption: CardReading
  hour?: CardReading
}) {
  const target = siteTarget(vhost)
  const kind = cardKind(siteKind(vhost))
  const destination = siteDestination(vhost)
  const answering = cardAnswering(backend, { kind, destination })
  const line = [kind, answering, destination].filter(Boolean).join(" · ")
  // Keep exposure beside health whenever the TLS column no longer fits.
  const risk =
    encryption.word === "Plain HTTP"
      ? encryption.word
      : encryption.tone && encryption.detail
        ? `TLS · ${encryption.detail}`
        : undefined
  return (
    <ChoiceRow
      href={target.href}
      verb={target.verb}
      // Below the width the readings are drawn from, nothing stands in
      // `trailing`, and its gap would end the name short of the card's edge.
      className="@max-xl:pr-0"
      leading={<RouteMark vhost={vhost} backend={backend} />}
      title={siteTitle(vhost)}
      description={
        <>
          <span className="@xl:hidden">
            <span className={TEXT_TONE[standing.dot]}>{standing.word}</span>
            {" · "}
          </span>
          {risk && (
            <span className={cn("@3xl:hidden", encryption.tone && READING_TONE[encryption.tone])}>
              {risk}
            </span>
          )}
          {!risk && <span className="@xl:hidden">{kind}</span>}
          <span
            className={cn(
              "flex min-w-0 items-center gap-1.5",
              risk ? "@max-3xl:hidden" : "@max-xl:hidden",
            )}
            title={line}
          >
            <span className="shrink-0">{answering ? `${kind} · ${answering}` : kind}</span>
            {destination && (
              <>
                <span aria-hidden className="shrink-0">
                  ·
                </span>
                <span className="truncate font-mono">{destination}</span>
              </>
            )}
          </span>
        </>
      }
      trailing={
        <span className="flex items-center gap-6 @max-xl:hidden">
          <Reading
            slot="state"
            className="w-40"
            reading={standing}
            word={<Status tone={standing.dot} label={standing.word} />}
          />
          <Reading slot="tls" className="w-32 @max-3xl:hidden" reading={encryption} />
          <Reading
            slot="hour"
            className="w-24 text-right @max-4xl:hidden [&>span]:justify-end"
            reading={hour}
          />
        </span>
      }
    />
  )
}
