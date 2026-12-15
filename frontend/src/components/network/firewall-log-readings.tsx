"use client"

import { Shield, Stopwatch } from "@/components/icons"
import type { FirewallStatus } from "@/lib/types"
import { NoReading, ReadingLine, ReadingLines, ReadingMark } from "@/components/reading-line"
import { limitedKeys } from "@/components/network/firewall-words"
import { refusesByDefault } from "@/components/network/firewall-reading"

/** What the firewall's log adds up to over its window. */
export type FirewallCounts = {
  /** Packets no rule let in. */
  blocked?: number
  /** The distinct addresses they came from. */
  sources?: number
  /** Connections a rate limit turned away. */
  limited?: number
  /** The window in a few words: "in 24h". */
  window: string
  /** Narrow the log at the page's foot to what a figure counts. */
  onBlocked: () => void
  onLimited: () => void
}

/**
 * What the rules did, from the firewall's own log: what was refused and from
 * how many addresses, and what a rate limit turned away, each a line that
 * narrows the log at the page's foot to the lines it counts.
 *
 * Until 0.9.22 these were said on the nodes of a picture of the inbound path
 * (#721), whose ports and default the Rules table and the Defaults section
 * say on their own. A firewall that is not logging has no figures, and the
 * lines are not drawn rather than drawn as zeroes.
 */
export function FirewallLogReadings({
  status,
  counts,
}: {
  status: FirewallStatus
  counts: FirewallCounts
}) {
  const policy = status.policy?.incoming
  const limited = [...limitedKeys(status)]
  return (
    <ReadingLines data-slot="firewall-log-readings">
      <ReadingLine
        mark={
          <ReadingMark
            glyph={Shield}
            tone={refusesByDefault(policy) ? "default" : "warning"}
            hue="var(--chart-1)"
          />
        }
        name="Refused"
        hint={policy ? `by the inbound default, ${policy}` : "no inbound default reported"}
        onPress={counts.onBlocked}
        label="Show the lines the firewall refused"
      >
        {counts.blocked === undefined ? (
          <NoReading>Reading the log…</NoReading>
        ) : (
          <span className="numeric" data-testid="refused-reading">
            {counts.blocked.toLocaleString()} refused
            {counts.sources !== undefined &&
              ` from ${counts.sources.toLocaleString()} address${counts.sources === 1 ? "" : "es"}`}{" "}
            {counts.window}
          </span>
        )}
      </ReadingLine>
      <ReadingLine
        mark={<ReadingMark glyph={Stopwatch} hue="var(--chart-4)" />}
        name="Rate-limited"
        hint={
          limited.length === 0
            ? "no rule limits a port"
            : limited.length === 1
              ? `at ${limited[0]}, the one port a rule limits`
              : `at ${limited.join(", ")}`
        }
        onPress={counts.onLimited}
        label="Rate-limited, show the lines a limit turned away"
      >
        {counts.limited === undefined ? (
          <NoReading>Reading the log…</NoReading>
        ) : (
          <span className="numeric" data-testid="limited-reading">
            {counts.limited.toLocaleString()} turned away {counts.window}
          </span>
        )}
      </ReadingLine>
    </ReadingLines>
  )
}
