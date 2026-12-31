"use client"

import { plural } from "@/lib/format"
import { describeClient } from "@/lib/clients"
import type { DashboardConfigReport } from "@/lib/types"
import { Detail, DetailList } from "@/components/detail-list"
import { ProductGlyph } from "@/components/product-logo"
import { StatusDot } from "@/components/status-dot"
import { cn } from "@/lib/utils"

/**
 * How this tab reaches the dashboard, as the things a request passes through
 * in order, one row each: this browser, the network it arrives on, Caddy with
 * the certificate's issuer, and the two loopback services Caddy hands it to —
 * Next.js for the pages, Go for `/api`.
 *
 * It was drawn as a path of marks joined by lines until 13 Dec 2026, when the
 * operator took every such diagram out; the facts it carried — where this tab
 * comes from, the network and how many are allowed, the proxy's port and
 * certificate, and the loopback ports — are the rows. While a restart is in
 * flight the containers are being replaced, so the two services carry an
 * amber dot until it is over; the rows keep their height either way.
 */
export function StackFacts({
  report,
  restarting,
}: {
  report: DashboardConfigReport
  restarting: boolean
}) {
  const s = report.settings
  const network = networkReading(report)
  const here = window.location.hostname
  const reached =
    here === s.site
      ? "on the configured address"
      : here === "localhost" || here === "127.0.0.1"
        ? "through an SSH tunnel"
        : `at ${here}`
  const allowed = s.allowedCidrs.split(",").filter((entry) => entry.trim()).length
  const certificate = certificateReading(report)
  const dot = <StatusDot tone={restarting ? "warning" : "running"} />

  return (
    <DetailList labelWidth="fixed" data-slot="stack-facts" stackOnNarrow className="wrap-anywhere">
      <Detail label="You">
        {describeClient(navigator.userAgent)}, {reached}
      </Detail>
      <Detail label={network.eyebrow}>
        <span className="font-id">{network.title}</span>
        {network.hint && (
          <>
            {" · "}
            <span className={cn(network.address && "font-id")}>{network.hint}</span>
          </>
        )}
        {" · "}
        {plural(allowed, "network")} allowed
      </Detail>
      <Detail label="Proxy">
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
          <span>
            Caddy on <span className="numeric font-id text-foreground">:{s.port}</span>
          </span>
          <span aria-hidden>·</span>
          <span className="inline-flex items-center gap-1.5">
            {certificate.product && <ProductGlyph id={certificate.product} />}
            {certificate.label}
          </span>
        </span>
      </Detail>
      <Detail label="Frontend">
        <span className="inline-flex items-start gap-1.5">
          <span className="flex h-[1lh] items-center">{dot}</span>
          <span>
            Next.js on <Loopback port={s.frontendPort} /> · every page
          </span>
        </span>
      </Detail>
      <Detail label="Backend">
        <span className="inline-flex items-start gap-1.5">
          <span className="flex h-[1lh] items-center">{dot}</span>
          <span>
            Go on <Loopback port={s.backendPort} /> · /api and /healthz
          </span>
        </span>
      </Detail>
    </DetailList>
  )
}

function Loopback({ port }: { port: number }) {
  return (
    <span className="numeric font-id">
      <span className="text-muted-foreground">127.0.0.1</span>
      <span className="text-foreground">:{port}</span>
    </span>
  )
}

/** The network a request arrives on, as the settings say it is reached. */
function networkReading(report: DashboardConfigReport): {
  eyebrow: string
  title: string
  hint?: string
  /** The hint is an address rather than words. */
  address?: boolean
} {
  const s = report.settings
  if (s.tls === "tailscale") {
    return {
      eyebrow: "Tailnet",
      title: report.tailscale.hostname ?? s.site,
      hint: s.bind || report.tailscale.ip4,
      address: true,
    }
  }
  if (s.site === "localhost" || s.tls === "off") {
    return { eyebrow: "Loopback", title: "localhost", hint: "an SSH tunnel's end" }
  }
  return {
    eyebrow: "Network",
    title: s.site,
    hint: s.bind || undefined,
    address: true,
  }
}

/**
 * The certificate on the proxy as its issuer: what is on disk, not what the
 * mode promises, so a Tailscale install still waiting for its certificate is
 * drawn on Caddy's own CA.
 */
export function certificateReading(report: DashboardConfigReport): {
  label: string
  product?: string
  trusted: boolean
} {
  const { tls } = report.settings
  if (tls === "off") return { label: "plain HTTP", trusted: false }
  if (tls === "tailscale" && report.certificate.issued) {
    return { label: "Let's Encrypt", product: "lets-encrypt", trusted: true }
  }
  return { label: "Caddy's own CA", product: "caddy", trusted: false }
}

/** The address as a browser would be given it, each part in its own hue. */
export function EndpointText({ url, className }: { url: string; className?: string }) {
  const match = /^(https?:\/\/)([^:/]+)(:\d+)?(.*)$/.exec(url)
  if (!match) return <span className={cn("font-id", className)}>{url}</span>
  const [, scheme, host, port, rest] = match
  return (
    <span className={cn("min-w-0 truncate font-id", className)}>
      <span className="text-muted-foreground">{scheme}</span>
      <span className="text-foreground">{host}</span>
      {port && <span className="numeric text-foreground">{port}</span>}
      {rest && <span className="text-muted-foreground">{rest}</span>}
    </span>
  )
}
