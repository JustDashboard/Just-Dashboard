"use client"

import {
  ArrowUpRight,
  Connection,
  Cpu,
  Crosshair,
  Envelope,
  Fingerprint,
  Globe,
  Inspect,
  Key,
  Lightning,
  LockClosed,
  NetworkDevice,
  Route,
  Router,
  Shield,
  Wrench,
  type Icon,
} from "@/components/icons"
import { linkGlyph, linkProduct } from "@/components/network/marks"
import { TEXT_TONE, type DotTone } from "@/components/tone"
import type { NetworkLink } from "@/lib/types"
import { cn } from "@/lib/utils"

/**
 * What a saved run is drawn as: the glyph of the question its tool asks. A
 * run is no product, so it takes a tile with a glyph (§14), and the same
 * glyph wherever the run appears — its row and its page’s header.
 */
const TOOL_GLYPHS: Record<string, Icon> = {
  dns: Globe,
  dnsauth: Globe,
  ping: Route,
  traceroute: Route,
  route: Route,
  mtu: Route,
  port: Connection,
  scan: Connection,
  banner: Connection,
  ssh: Key,
  http: Globe,
  httpsec: Shield,
  tls: LockClosed,
  tlssurvey: LockClosed,
  siteaudit: Globe,
  mx: Envelope,
  starttls: LockClosed,
  dnsbl: Shield,
  asn: Fingerprint,
  whois: Fingerprint,
  capabilities: Cpu,
  capture: Crosshair,
  listeners: Router,
  egress: ArrowUpRight,
  neigh: NetworkDevice,
  wol: Lightning,
}

export function toolGlyph(run: { kind?: string; request: { tool: string } }): Icon {
  if (run.kind === "investigation") return Inspect
  return TOOL_GLYPHS[run.request.tool] ?? Wrench
}

/**
 * What a capture is drawn as: the interface it listens on, as the Network
 * pages draw a device (`network/marks.tsx`) — Docker's bridge, a WireGuard or
 * Tailscale tunnel as the product that made it, anything else as its kind. A
 * device that has gone since, or one not read yet, keeps the plain glyph.
 */
export function interfaceMark(name: string, links: NetworkLink[] | undefined) {
  const link = links?.find((row) => row.name === name)
  return {
    product: link ? linkProduct(link) : undefined,
    glyph: link ? linkGlyph(link.kind) : NetworkDevice,
  }
}

/** On narrow rows keep outcome and test together, then give the target its own line. */
export function DiagnosticFacts({
  tone,
  state,
  subject,
  target,
}: {
  tone: DotTone
  state: string
  subject: React.ReactNode
  target: string
}) {
  return (
    <>
      <span className={cn("font-sans @2xl/choice:hidden", TEXT_TONE[tone])}>
        {state}
        <span className="text-muted-foreground"> · </span>
      </span>
      {subject}
      <span className="@max-2xl/choice:hidden"> · </span>
      <span
        className="@max-2xl/choice:block @max-2xl/choice:truncate @max-3xs/choice:whitespace-normal"
        title={target}
      >
        <span className="font-mono">{target}</span>
      </span>
    </>
  )
}
