"use client"

import { useMemo } from "react"
import type { PollState } from "@/hooks/use-poll"
import type { LogLine } from "@/lib/types"
import type { LensReadingsState } from "@/components/logs/lens-readings"
import {
  ServiceLogs,
  type ServiceLogSource,
  type ServiceLogsProps,
} from "@/components/logs/service-logs"
import { LogPaneWaiting } from "@/components/security/view-frame"
import { ErrorState } from "@/components/state"
import type { Verb } from "@/components/verbs"

/**
 * Where the pane keeps its reading for the tab. The page reads the filter
 * kept under it (`.filter`, as `ServiceLogs` keeps it) to know when the
 * reader has moved off a narrowing a day's count asked for.
 */
export const SSH_LOG_KEY = "security.ssh.log"

/**
 * The auth log as the SSH page's workbench: a framed pane on the page's
 * column, the window's height, no tiles over it (`WorkbenchView`). The file
 * is auth.log on Debian and Ubuntu, secure on the RHEL family, else the
 * journal of sshd and the programs beside it (`host-logs.ts`), and the pane
 * says which it read.
 *
 * An attacker's address is blocked from the line it is on; a reading pressed
 * on the Overview arrives as `ask` and narrows the pane to what it counts.
 */
export function SSHLog({
  log,
  ask,
  lineVerbs,
  readings,
}: {
  log: PollState<ServiceLogSource>
  ask?: ServiceLogsProps["ask"]
  lineVerbs: (line: LogLine) => Verb[]
  readings: LensReadingsState
}) {
  const sources = useMemo(() => (log.data ? [log.data] : undefined), [log.data])
  if (!sources) {
    // A read that failed is said in the gutter, as the Overview says it; one
    // still out is the pane it will be, so the log lands in a frame that is
    // already there.
    return log.error ? (
      <div className="max-sm:px-5">
        <ErrorState error={log.error} onRetry={log.refresh} retryable />
      </div>
    ) : (
      <LogPaneWaiting label="Finding the auth log" />
    )
  }
  return (
    <ServiceLogs
      sources={sources}
      storageKey={SSH_LOG_KEY}
      lineVerbs={lineVerbs}
      ask={ask}
      answeredBy={readings}
      size="fill"
      className="min-h-0 flex-1"
    />
  )
}
