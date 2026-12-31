"use client"

import type { SitePreflightCheck, PreflightLevel, SiteSpec } from "@/lib/types"
import { INLINE_LINK } from "@/components/inline-link"
import { cn } from "@/lib/utils"
import { StatusDot, type DotTone } from "@/components/status-dot"
import { checkField } from "./validation"

const CHECK_TONE: Record<PreflightLevel, DotTone> = {
  ok: "running",
  info: "stopped",
  warning: "warning",
  fail: "danger",
}

/**
 * Where each domain points, from the preflight.
 *
 * The first question of every reverse-proxy setup and the cause of most of the
 * failures: certbot cannot prove control of a name that resolves somewhere
 * else, and the error it gives says "challenge failed" rather than "your DNS
 * is not updated yet". Every domain, not only the first: a www alias that
 * points elsewhere fails the certificate order just the same.
 */
export function DomainChecks({ checks }: { checks: SitePreflightCheck[] }) {
  if (checks.length === 0) return null
  return (
    <ul className="-mt-3 space-y-1">
      {checks.map((check) => (
        <li key={check.id} className="flex items-start gap-2 text-hint leading-relaxed">
          <StatusDot tone={CHECK_TONE[check.level]} className="mt-1.5" />
          <span className="min-w-0 text-muted-foreground">
            <span className="font-mono text-foreground">{check.domain}</span> {check.title}.{" "}
            {check.level !== "ok" && check.detail}
          </span>
        </li>
      ))}
    </ul>
  )
}

export function SiteChecks({
  checks,
  spec,
  repair,
}: {
  checks: SitePreflightCheck[]
  spec: SiteSpec
  repair?: (id: string) => void
}) {
  return (
    <ul className="divide-y divide-hairline">
      {checks.map((check) => {
        const field = repair && check.level !== "ok" && checkField(spec, check.id)
        return (
          <li key={check.id} className="flex items-start gap-2.5 py-2.5 text-body">
            <StatusDot tone={CHECK_TONE[check.level]} className="mt-1.5" />
            <span className="min-w-0 leading-relaxed">
              <span className="font-medium">
                {check.domain && <span className="font-mono">{check.domain}: </span>}
                {check.title}
              </span>
              {check.detail && (
                <span className="block wrap-anywhere text-muted-foreground">{check.detail}</span>
              )}
              {field && repair && (
                <button
                  type="button"
                  className={cn(INLINE_LINK, "block min-h-11")}
                  aria-label={`Edit field for ${check.title}`}
                  onClick={() => repair(field)}
                >
                  Edit field
                </button>
              )}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
