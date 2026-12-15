"use client"

import { useSearchParams } from "next/navigation"
import { DesktopDevice, Location } from "@/components/icons"
import { plural } from "@/lib/format"
import type { WGInterface, WGPeer } from "@/lib/types"
import { Rail, RailLine, RailName, RailRow } from "@/components/rail"
import { StatusDot } from "@/components/status-dot"
import { peerFindings, peerHref, peerSeen, peerSegment, peerTone } from "./tunnel-reading"

const DOT = { success: "running", warning: "warning", neutral: "stopped" } as const

/**
 * A tunnel's peers, beside the one that is open, in the order its picture
 * draws them: the ones with a finding first, then as the tunnel's file lists
 * them. The picture has no filter, so neither has this. Each row is a link to
 * the peer on the view on screen, with when it was last heard.
 */
export function PeerRail({
  tunnel,
  peers,
  alerts,
  current,
  loading,
  error,
  onRetry,
}: {
  tunnel: string
  peers: WGPeer[]
  alerts: WGInterface["alerts"]
  /** The open peer's segment. */
  current: string
  loading: boolean
  error?: Error
  onRetry?: () => void
}) {
  const tab = useSearchParams().get("tab") ?? undefined
  return (
    <Rail
      slot="peer-rail"
      label={`Peers on ${tunnel}`}
      caption={loading && peers.length === 0 ? "Reading the peers…" : plural(peers.length, "peer")}
      rows={peers}
      keyOf={peerSegment}
      current={(peer) => peerSegment(peer) === current}
      row={(peer, open) => {
        const name = peer.name || peer.address
        const findings = peerFindings({ alerts }, peer).length
        return (
          <RailRow
            item={peerSegment(peer)}
            name={name}
            current={open}
            href={peerHref(tunnel, peer, tab)}
            mark={
              <span className="flex size-7 items-center justify-center rounded-md border bg-card text-muted-foreground">
                {peer.kind === "site" ? (
                  <Location aria-hidden className="size-4" />
                ) : (
                  <DesktopDevice aria-hidden className="size-4" />
                )}
              </span>
            }
            dot={<StatusDot tone={DOT[peerTone(peer, findings)]} className="size-1.5" />}
          >
            <RailName current={open} mono={!peer.name}>
              {name}
            </RailName>
            <RailLine>{peerSeen(peer)}</RailLine>
          </RailRow>
        )
      }}
      loading={loading}
      loadingRows={4}
      error={error}
      onRetry={onRetry}
    />
  )
}
