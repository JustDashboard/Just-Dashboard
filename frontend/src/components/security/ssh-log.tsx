"use client"

import { useMemo } from "react"
import type { PollState } from "@/hooks/use-poll"
import type { LogLine } from "@/lib/types"
import type { LensReadingsState } from "@/components/logs/lens-readings"
import { LoadingRows } from "@/components/loading"
import {
  ServiceLogs,
  type ServiceLogSource,
  type ServiceLogsProps,
} from "@/components/logs/service-logs"
import { ErrorState } from "@/components/state"
import type { Verb } from "@/components/verbs"

/**
 * The auth log as the SSH page's workbench: a framed pane on the page's
 * column, the window's height, no tiles over it (`WorkbenchView`). The file is auth.log on Debian and
 * Ubuntu, secure on the RHEL family, else the journal of sshd and the
 * programs beside it (`host-logs.ts`), and the pane says which it read.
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
    return (
      <div className="max-sm:px-5">
        {log.error ? (
          <ErrorState error={log.error} onRetry={log.refresh} retryable />
        ) : (
          <LoadingRows rows={8} hold />
        )}
      </div>
    )
  }
  return (
    <ServiceLogs
      sources={sources}
      storageKey="security.ssh.log"
      lineVerbs={lineVerbs}
      ask={ask}
      answeredBy={readings}
      size="fill"
      className="min-h-0 flex-1"
    />
  )
}
