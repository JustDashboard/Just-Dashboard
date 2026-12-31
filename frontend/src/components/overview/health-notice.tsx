"use client"

import { get } from "@/lib/api"
import { type DashboardHealth, healthProblems } from "@/lib/dashboard-health"
import { usePoll } from "@/hooks/use-poll"
import { Warning } from "@/components/icons"
import { Notice } from "@/components/state"

/** The store is asked every fifteen seconds; twice that is soon enough to say what it found. */
const POLL = 30_000

/**
 * Overview reports problems even while the container stays healthy. A task
 * can keep crashing or miss scheduled backups without stopping the server.
 */
export function DashboardHealthNotice() {
  const health = usePoll(
    (signal) => get<DashboardHealth>("/dashboard/health", undefined, signal),
    POLL,
  )
  const problems = healthProblems(health.data)
  if (problems.length === 0) return null
  return (
    <>
      {problems.map((problem) => (
        <Notice key={problem.key} tone={problem.tone} icon={Warning} title={problem.title}>
          <p>{problem.body}</p>
          {problem.detail && (
            <p className="mt-1 font-id text-hint wrap-anywhere text-foreground">{problem.detail}</p>
          )}
        </Notice>
      ))}
    </>
  )
}
