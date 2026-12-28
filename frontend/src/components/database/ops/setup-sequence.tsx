import type { RunPhase } from "@/components/run-phases"
import { Status } from "@/components/status-dot"
import { POWER } from "@/components/database/home/power"

/** Load, restart, then create. Keep each statement and its warning with the
 * step that needs it, including when only the first two steps apply. */
export function SetupSequence({
  label,
  steps,
}: {
  label: string
  steps: readonly (RunPhase & { detail?: React.ReactNode })[]
}) {
  const current = steps.findIndex(({ state }) => state !== "passed")
  return (
    <ol data-slot="setup-sequence" aria-label={label} className="divide-y divide-hairline">
      {steps.map(({ label, state, detail }, index) => (
        <li
          key={label}
          aria-current={index === current ? "step" : undefined}
          className="flex min-w-0 gap-3 py-3 first:pt-0 last:pb-0"
        >
          <span aria-hidden className="numeric w-3 shrink-0 text-body text-muted-foreground">
            {index + 1}
          </span>
          <div className="min-w-0 flex-1 space-y-2 wrap-anywhere">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="text-body font-medium">{label}</span>
              {state === "passed" ? (
                <Status verdict="ok" label="Done" />
              ) : state === "running" ? (
                <Status
                  tone="notice"
                  live
                  label={index === 1 ? POWER.restart.progressive : "Running…"}
                />
              ) : state === "failed" ? (
                <Status tone="danger" label="Failed" />
              ) : index === current ? (
                <Status verdict="notice" label="Next" />
              ) : (
                <Status tone="stopped" label="Waiting" />
              )}
            </div>
            {detail && (
              <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
                {detail}
              </div>
            )}
          </div>
        </li>
      ))}
    </ol>
  )
}
