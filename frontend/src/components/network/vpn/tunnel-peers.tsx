"use client"

import { useEffect, useMemo } from "react"
import Link from "next/link"
import { DesktopDevice, Location, WarningFill } from "@/components/icons"
import { bytes, plural, relativeTime } from "@/lib/format"
import type { WGAlert, WGInterface, WGPeer } from "@/lib/types"
import { useViewState } from "@/lib/view-state"
import { WireMark } from "@/components/wire/wire"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Row, RowList, RowsSkeleton } from "@/components/row-list"
import { INLINE_LINK } from "@/components/inline-link"
import {
  drawnPeers,
  findingWords,
  peerFindings,
  peerSeen,
  peerTone,
  tunnelFindings,
  tunnelHref,
} from "./tunnel-reading"

/** How many peers a side lists on the VPN page; the tunnel's own page lists them all. */
export const PEERS_DRAWN = 6

type Shape = { devices: number; sites: number }

/** A tunnel nobody has opened here yet waits as three devices and two sites. */
const UNSEEN: Shape = { devices: 3, sites: 2 }

const shapeKey = (whole: boolean) => `network.vpn.peers.${whole ? "tunnel" : "list"}`

/**
 * One WireGuard tunnel's peers, as two lists: the devices that dial in and
 * the sites it joins, each a row with when it was last heard, its address or
 * the networks it routes, what it has moved, and what about it needs a look
 * in a few amber words (the sentence is in the peer's sheet). The ones with a
 * finding come first, so a list cut to what fits never hides one. Pressing a
 * peer opens it; adding one is the tunnel's line's command. Findings about
 * the tunnel itself are said over the lists.
 *
 * A wiring picture of the devices, the tunnel and its sites stood here until
 * 0.9.3 (#721). How many rows each list had is kept for the next visit
 * (`TunnelPeersWaiting`), so the lists that land are the height of the ones
 * that waited.
 */
export function TunnelPeers({
  tunnel,
  onPeer,
  max,
  remember = true,
}: {
  tunnel: WGInterface
  onPeer: (peer: WGPeer) => void
  /** List this many peers a side and send the rest to the tunnel's page. */
  max?: number
  /** Keep its shape for the waiting lists: the first tunnel of a page of several. */
  remember?: boolean
}) {
  const sides = useMemo(() => {
    const side = (site: boolean) =>
      drawnPeers(
        tunnel.peers.filter((p) => (p.kind === "site") === site),
        tunnel.alerts,
      )
    return { devices: side(false), sites: side(true) }
  }, [tunnel])
  const loose = tunnelFindings(tunnel)
  const [kept, keep] = useViewState<Shape>(shapeKey(max === undefined), UNSEEN)
  const shape = useMemo(
    () => ({
      devices: shown(sides.devices.length, max),
      sites: shown(sides.sites.length, max),
    }),
    [sides, max],
  )
  useEffect(() => {
    if (remember && (kept.devices !== shape.devices || kept.sites !== shape.sites)) keep(shape)
  }, [remember, kept, shape, keep])

  return (
    <div data-slot="tunnel-peers" className="flex min-w-0 flex-col gap-6">
      {loose.length > 0 && (
        <p role="note" aria-label={`${tunnel.name} findings`} className="text-hint text-warning">
          {loose.map(findingSentence).join(" · ")}
        </p>
      )}
      <PeerSide
        title="Devices"
        empty="No device yet."
        tunnel={tunnel}
        peers={sides.devices}
        max={max}
        onPeer={onPeer}
      />
      <PeerSide
        title="Sites"
        empty="No site joined."
        tunnel={tunnel}
        peers={sides.sites}
        max={max}
        onPeer={onPeer}
      />
    </div>
  )
}

/** The rows a side lists for so many peers: all of them, or `max` and a "more" row. */
function shown(count: number, max?: number) {
  return max !== undefined && count > max + 1 ? max + 1 : count
}

function PeerSide({
  title,
  empty,
  tunnel,
  peers,
  max,
  onPeer,
}: {
  title: string
  empty: string
  tunnel: WGInterface
  peers: WGPeer[]
  max?: number
  onPeer: (peer: WGPeer) => void
}) {
  const cut = max !== undefined && peers.length > max + 1
  const listed = cut ? peers.slice(0, max) : peers
  return (
    <Panel plain aria-label={title}>
      <PanelHeader title={title} count={peers.length} />
      <PanelBody>
        {peers.length === 0 ? (
          <p className="text-hint text-muted-foreground">{empty}</p>
        ) : (
          <RowList>
            {listed.map((peer) => (
              <PeerRow key={peer.publicKey} tunnel={tunnel} peer={peer} onPeer={onPeer} />
            ))}
            {cut && (
              <li className="px-5 py-3 text-hint text-muted-foreground">
                <Link href={tunnelHref(tunnel.name)} className={INLINE_LINK}>
                  {plural(
                    peers.length - listed.length,
                    `more ${title.toLowerCase().replace(/s$/, "")}`,
                  )}
                </Link>{" "}
                on the tunnel&rsquo;s page
              </li>
            )}
          </RowList>
        )}
      </PanelBody>
    </Panel>
  )
}

function PeerRow({
  tunnel,
  peer,
  onPeer,
}: {
  tunnel: WGInterface
  peer: WGPeer
  onPeer: (peer: WGPeer) => void
}) {
  const site = peer.kind === "site"
  const findings = peerFindings(tunnel, peer)
  const tone = peerTone(peer, findings.length)
  const name = peer.name || peer.address
  const reach = site
    ? peer.allowedIps.filter((ip) => ip !== peer.address).join(", ") || peer.address
    : peer.address
  const moved = peer.rxBytes > 0 || peer.txBytes > 0
  return (
    <Row
      onClick={() => onPeer(peer)}
      leading={
        <span className="relative flex">
          <WireMark tone={tunnel.up ? tone : "neutral"} size="sm">
            {site ? <Location aria-hidden /> : <DesktopDevice aria-hidden />}
          </WireMark>
          {findings.length > 0 && (
            <span
              aria-hidden
              data-slot="peer-finding-mark"
              className="absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full bg-background text-warning"
            >
              <WarningFill className="size-3.5" />
            </span>
          )}
        </span>
      }
      title={
        <>
          {/* The row opens the peer's sheet: said first, so a voice or a
              screen reader names the press before the peer's facts. */}
          <span className="sr-only">Open </span>
          {peer.name || <span className="align-top font-mono">{peer.address}</span>}
        </>
      }
      subtitle={
        <>
          {/* On the line's top, not its baseline: the mono face's own
              baseline grew the row a pixel over the rows that waited. */}
          <span className="align-top font-mono" title={reach}>
            {reach}
          </span>
          {moved && (
            <span className="numeric">
              {" · "}↓ {bytes(peer.rxBytes)} ↑ {bytes(peer.txBytes)}
            </span>
          )}
          {findings.length > 0 && (
            <>
              {" · "}
              <span
                role="note"
                aria-label={`${name} findings`}
                title={findings.map(findingSentence).join("\n")}
                className="text-warning"
              >
                {findings.map(findingWords).join(" · ")}
              </span>
            </>
          )}
        </>
      }
      trailing={<span className="text-hint text-muted-foreground">{peerSeen(peer)}</span>}
    />
  )
}

/**
 * A tunnel's peers before they are read, on the shape the last ones had: as
 * many rows a side, so the lists that land are the height of the ones that
 * waited. `whole` is a tunnel's own page.
 */
export function TunnelPeersWaiting({ whole = false }: { whole?: boolean }) {
  const [kept] = useViewState<Shape>(shapeKey(whole), UNSEEN)
  return (
    <div data-slot="tunnel-peers" data-loading aria-busy className="flex min-w-0 flex-col gap-6">
      {(["Devices", "Sites"] as const).map((title) => {
        const rows = title === "Devices" ? kept.devices : kept.sites
        return (
          <Panel plain key={title}>
            <PanelHeader title={title} />
            <PanelBody>
              {rows === 0 ? (
                <p className="text-hint text-muted-foreground">&nbsp;</p>
              ) : (
                <RowsSkeleton rows={rows} />
              )}
            </PanelBody>
          </Panel>
        )
      })}
    </div>
  )
}

/** A finding as its sentence and since when. */
export function findingSentence(finding: WGAlert) {
  return finding.since
    ? `${finding.message} · since ${relativeTime(new Date(finding.since * 1000).toISOString())}`
    : finding.message
}
