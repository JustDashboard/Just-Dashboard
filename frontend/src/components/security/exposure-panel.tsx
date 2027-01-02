"use client"

import { Fact } from "@/components/fact-line"
import { Connection, Globe, RotateClockwise, Router, type Icon } from "@/components/icons"
import type { Exposure } from "@/lib/types"
import { IdentityHeader } from "@/components/identity-header"
import { NetworkFact } from "@/components/client-mark"
import { networkOf } from "@/lib/clients"
import { Status, type Verdict } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Stale } from "@/components/stale"
import { useRetryFocus } from "@/components/security/retry-focus"

export const EXPOSURE_GRADE: Record<Exposure["grade"], { label: string; verdict: Verdict }> = {
  tailscale: { label: "Tailscale only", verdict: "ok" },
  tunnel: { label: "SSH tunnel only", verdict: "ok" },
  private: { label: "Private network", verdict: "ok" },
  public: { label: "Public addresses", verdict: "warning" },
  open: { label: "Open to the internet", verdict: "critical" },
}

/**
 * The mark for how the panel is reached, where it is no product: a tunnel is
 * a connection, a private network a router, and the two internet grades the
 * globe. The tailnet is Tailscale's own mark.
 */
const GRADE_GLYPH: Record<Exposure["grade"], Icon> = {
  tailscale: Connection,
  tunnel: Connection,
  private: Router,
  public: Globe,
  open: Globe,
}

/**
 * How this dashboard is reachable — the security property the whole product
 * rests on, and the one that lives in an env file nobody opens again after
 * install day. On screen it stays true: a machine that quietly became
 * reachable from the internet says so here instead of waiting to be found.
 *
 * It is the section's identity line: the way in drawn as itself (Tailscale's
 * mark on a tailnet-only panel), the grade beside the title in the colour of its
 * verdict (an allowlist that admits every address is "Open to the internet"
 * in red), and after it only what the line is read for: the address this
 * browser arrived from, which every lockout guard on these pages compares
 * against, and this host's tailnet address. The
 * allowed ranges and the interfaces are the Protection table's Dashboard
 * access row, so the line does not say them twice.
 */
export function ExposureIdentity({
  exposure,
  failed,
  stale,
  onRetry,
  aside,
}: {
  exposure: Exposure | undefined
  /** The read failed and holds nothing: the line says so, with Retry. */
  failed?: boolean
  /** The read after `exposure` failed: it is the last reading, and says so. */
  stale?: Error
  onRetry?: () => void
  aside?: React.ReactNode
}) {
  // Answered, Retry goes away: the focus goes to the grade it brought.
  const pressed = useRetryFocus(
    () => exposure !== undefined,
    () => document.querySelector<HTMLElement>("[data-slot=exposure-grade]"),
  )
  if (!exposure && failed) {
    return (
      <IdentityHeader
        label="About dashboard access"
        title="Dashboard access"
        fallback={Globe}
        state={<Status tone="warning" label="Unreadable" />}
        facts={<Fact>How the dashboard is reached</Fact>}
        command={
          onRetry && (
            <Button
              size="sm"
              variant="outline"
              aria-label="Retry how the dashboard is reached"
              onClick={() => {
                pressed("exposure")
                onRetry()
              }}
            >
              <RotateClockwise aria-hidden />
              Retry
            </Button>
          )
        }
        aside={aside}
      />
    )
  }
  if (!exposure) {
    return (
      <IdentityHeader
        loading
        label="About dashboard access"
        title="Dashboard access"
        state
        aside={aside}
      />
    )
  }
  const grade = EXPOSURE_GRADE[exposure.grade]
  const clientAddress = (
    <span
      className="font-id text-foreground"
      title="The address this browser is reaching the dashboard from"
    >
      {exposure.client}
    </span>
  )
  return (
    <IdentityHeader
      mark={exposure.grade === "tailscale" ? "tailscale" : undefined}
      fallback={GRADE_GLYPH[exposure.grade]}
      label="About dashboard access"
      title="Dashboard access"
      state={
        // Retry disappears when the read lands. Leave room for the focus
        // ring on the grade that replaces it.
        <span
          data-slot="exposure-grade"
          tabIndex={-1}
          className="-mx-1 inline-flex min-w-0 items-center gap-2 rounded-sm px-1 py-0.5 focus-ring-inset"
        >
          <Status verdict={grade.verdict} label={grade.label} />
          <Stale error={stale} />
        </span>
      }
      facts={
        <>
          {exposure.client && (
            <Fact>
              <span className="inline-flex min-w-0 items-center gap-1 align-top">
                <span>you</span>
                {exposure.grade === "tailscale" &&
                networkOf(exposure.client).kind === "tailscale" ? (
                  clientAddress
                ) : (
                  <NetworkFact ip={exposure.client} address={clientAddress} />
                )}
              </span>
            </Fact>
          )}
          {exposure.tailscaleIp && (
            <Fact>
              <span className="inline-flex items-center gap-1 align-top">
                <span>this host</span>
                <span className="font-id text-foreground" title="This host's tailnet address">
                  {exposure.tailscaleIp}
                </span>
              </span>
            </Fact>
          )}
        </>
      }
      aside={aside}
    />
  )
}
