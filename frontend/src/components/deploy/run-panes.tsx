"use client"

import { useLayoutEffect, useRef, useState } from "react"
import Link from "@/components/link"
import { ArrowLeft, Information, ListUnordered, Logs, Notes } from "@/components/icons"
import { PaneHeader } from "@/components/panel"
import { PaneBack, PaneBar, type PaneStop } from "@/components/phone-panes"
import { Button } from "@/components/ui/button"
import type { DeploymentEngineRun } from "@/lib/types"
import { cn } from "@/lib/utils"
import { isActiveRun, RunStatus, runSubject } from "./vocabulary"
import { NAMES_PAGE } from "@/components/names-page"

export type RunStop = "logs" | "steps" | "step"
type PhoneStop = RunStop | "summary"

const RUN_STOPS: PaneStop<PhoneStop>[] = [
  { key: "logs", label: "Logs", icon: <Logs /> },
  { key: "steps", label: "Steps", icon: <ListUnordered /> },
  { key: "step", label: "Step details", icon: <Information /> },
]
const SHORT_STOPS: PaneStop<PhoneStop>[] = [
  ...RUN_STOPS,
  { key: "summary", label: "Summary", icon: <Notes /> },
]

/**
 * In landscape the identity and release path alone can fill a phone. Give
 * them their own stop, keeping the state and commands on every screen.
 * Visiting Summary leaves the reader's previous stop in place for Back.
 */
export function RunPanes({
  compact,
  projectId,
  run,
  identity,
  verbs,
  stop,
  onPick,
  outcome,
  record,
  children,
}: {
  compact: boolean
  projectId: number
  run: DeploymentEngineRun
  identity: React.ReactNode
  verbs: React.ReactNode
  stop: RunStop
  onPick: (stop: RunStop) => void
  outcome: React.ReactNode
  record: React.ReactNode
  children: React.ReactNode
}) {
  const [summary, setSummary] = useState(false)
  // Portrait already shows the summary. Turning back must keep the pane
  // chosen there, even when it was opened from a row rather than the bar.
  if (!compact && summary) setSummary(false)
  const shown = compact && summary ? "summary" : stop
  const pane = useRef<HTMLDivElement>(null)
  const previous = useRef(shown)
  const stepsTop = useRef(0)
  // The step row and its Back button leave the document on activation.
  // Restore the list's scroll first, then reveal the selected row if needed.
  useLayoutEffect(() => {
    const from = previous.current
    previous.current = shown
    const body = pane.current
    if (!body) return
    if (shown === "steps") body.scrollTop = stepsTop.current
    if (document.activeElement !== document.body) return
    if (shown === "step" && from === "steps") {
      body.querySelector<HTMLElement>("[data-step-heading]")?.focus({ preventScroll: true })
    } else if (shown === "steps" && from === "step") {
      body.querySelector<HTMLElement>('#run-details button[aria-pressed="true"]')?.focus()
    }
  }, [shown])
  const pick = (next: PhoneStop) => {
    setSummary(next === "summary")
    onPick(next === "summary" ? stop : next)
  }

  return (
    <div data-slot="run-panes" className="-mx-(--page-inset) flex min-h-0 flex-1 flex-col">
      {/* On a short screen this row says which deployment it is, so the page
          draws no title over it. */}
      {compact && (
        <PaneHeader {...NAMES_PAGE} className="gap-2 px-2 py-1">
          {summary ? (
            <PaneBack
              label={stop === "step" ? "Back to step details" : `Back to ${stop}`}
              onClick={() => setSummary(false)}
            />
          ) : stop === "step" ? (
            <PaneBack label="Back to steps" onClick={() => pick("steps")} />
          ) : (
            <Button asChild variant="ghost" size="icon-sm">
              <Link href={`/deploy/${projectId}/deployments`} aria-label="Back to deployments">
                <ArrowLeft />
              </Link>
            </Button>
          )}
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <span className="numeric shrink-0 text-body font-medium">
              <span className="max-sm:sr-only">Deployment </span>#{run.runNumber}
            </span>
            <RunStatus state={run.state} operation={run.operation} live />
            {!summary && (
              <span className="truncate text-body text-muted-foreground">{runSubject(run)}</span>
            )}
          </div>
          {verbs}
        </PaneHeader>
      )}

      {/* Preserve the search, stage and follow position through pane changes
          and rotation. A different stop must never remount the console. */}
      <div
        id="build-logs"
        className={cn(
          // The console's own footer is its last line, so it ends above the tab bar.
          "flex min-h-0 flex-1 flex-col pb-(--bottom-stack)",
          shown !== "logs" && "hidden",
        )}
      >
        {children}
      </div>
      {shown !== "logs" && (
        <div
          ref={pane}
          key={shown}
          onScroll={
            shown === "steps"
              ? (event) => {
                  stepsTop.current = event.currentTarget.scrollTop
                }
              : undefined
          }
          className="min-h-0 flex-1 space-y-6 overflow-y-auto px-(--page-inset) pt-4 pb-[calc(var(--bottom-stack,0px)+1rem)]"
        >
          {shown === "summary" ? (
            identity
          ) : (
            <>
              {shown === "steps" && outcome}
              {record || (
                <p className="text-body text-muted-foreground">
                  {isActiveRun(run.state) ? "No step has started yet." : "No step ran."}
                </p>
              )}
            </>
          )}
        </div>
      )}
      <PaneBar
        label="Deployment"
        stops={compact ? SHORT_STOPS : RUN_STOPS}
        active={shown}
        onPick={pick}
      />
    </div>
  )
}
