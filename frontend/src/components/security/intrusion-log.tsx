"use client"

import { useMemo } from "react"
import { journalSource } from "@/lib/log/sources"
import type { PollState } from "@/hooks/use-poll"
import {
  ServiceLogs,
  type ServiceLogSource,
  type ServiceLogsProps,
} from "@/components/logs/service-logs"
import { useAddressLineVerbs } from "@/components/security/log-section"
import { ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"

/**
 * The lines whose address a deny answers: every strike and ban, and the ones
 * fail2ban let go. An address it was told to ignore is one the operator
 * trusts, and is never offered.
 */
const OFFENCES = ["found", "ban", "increase", "restore_ban", "already_banned", "unban"]

/** CrowdSec's and Suricata's own units, beside fail2ban's log. */
export const CROWDSEC_SOURCE = journalSource("crowdsec.service")
export const SURICATA_SOURCE = journalSource("suricata.service")

/**
 * The engines' logs as the page's workbench: fail2ban's own log (its file,
 * else its unit's journal, `FAIL2BAN_LOG`), then CrowdSec's and Suricata's
 * units where they are installed, one source at a time behind the pane's own
 * picker. It was the foot of the fail2ban view, under four tiles, the jails
 * and the offenders, six screens down on a laptop; a log is a view of its
 * own now, the window's height and the sheet's width, and the last day's
 * counts on the fail2ban view each open it narrowed to what they count.
 */
export function IntrusionLog({
  fail2ban,
  crowdsec,
  suricata,
  source,
  ask,
  onChanged,
}: {
  /** fail2ban's log as `useHostLog` found it, where fail2ban is installed. */
  fail2ban?: PollState<ServiceLogSource>
  crowdsec: boolean
  suricata: boolean
  /** The source a press asked for. */
  source?: string
  ask?: ServiceLogsProps["ask"]
  onChanged: () => void
}) {
  const lineVerbs = useAddressLineVerbs({
    comment: "blocked from fail2ban's log",
    onBlocked: onChanged,
    blockOn: OFFENCES,
  })
  const own = fail2ban?.data
  const sources = useMemo<ServiceLogSource[]>(
    () => [
      ...(own ? [{ ...own, label: own.label || "fail2ban", product: "fail2ban" }] : []),
      ...(crowdsec
        ? [
            {
              id: CROWDSEC_SOURCE,
              label: "crowdsec.service",
              kind: "journal" as const,
              product: "crowdsec",
            },
          ]
        : []),
      ...(suricata
        ? [{ id: SURICATA_SOURCE, label: "suricata.service", kind: "journal" as const }]
        : []),
    ],
    [own, crowdsec, suricata],
  )

  // fail2ban's files not found is no reason to hide the other engines'
  // units: they are the picker's choices without it.
  if (fail2ban && !own && fail2ban.error && sources.length === 0)
    return (
      <div className="p-(--page-inset) [--page-inset:1.25rem] md:[--page-inset:2rem]">
        <ErrorState error={fail2ban.error} onRetry={fail2ban.refresh} retryable />
      </div>
    )
  // fail2ban's files are still being asked after: the pane waits for them
  // rather than opening on another engine's unit and moving.
  if (fail2ban && !own && !fail2ban.error)
    return (
      <div className="p-(--page-inset) [--page-inset:1.25rem] md:[--page-inset:2rem]">
        <LoadingRows rows={8} hold />
      </div>
    )
  if (sources.length === 0) return null
  return (
    <ServiceLogs
      sources={sources}
      source={source}
      storageKey="security.intrusion.log"
      pickerLabel="Engine log"
      lineVerbs={lineVerbs}
      ask={ask}
      flush
      size="fill"
      className="min-h-0 flex-1"
    />
  )
}
