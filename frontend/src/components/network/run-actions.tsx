"use client"

import { useState } from "react"
import { PromptDialog } from "@/components/prompt-dialog"
import { useConfirm } from "@/components/confirm-dialog"
import { Download, Pencil, RotateClockwise, StopCircle, Terminal, Trash } from "@/components/icons"
import { JobConsole, useJobConsole } from "@/components/job-console"
import type { Verb } from "@/components/verbs"
import { useAuth } from "@/hooks/use-auth"
import { del, getText, patch, post } from "@/lib/api"
import {
  diagnosticFinished,
  diagnosticNameProblem,
  diagnosticReading,
  type DiagnosticRun,
} from "@/lib/network/diagnostics"
import { runRequestLine, runTool } from "@/lib/network/runs-view"
import { notify } from "@/lib/toast"
import { toolGlyph } from "./diagnostic-marks"
import { StateMark } from "@/components/product-logo"

/**
 * What can be done to a saved run, declared once for its row and its page
 * (`components/verbs.tsx`): cancel it while it runs, rerun it once it has
 * ended, export it, delete it — the last only for an account the server lets
 * delete. The page adds renaming it and watching its job.
 */
export function useRunActions(
  run: DiagnosticRun,
  {
    onChanged,
    onRerun,
    onDeleted,
    page,
  }: {
    onChanged: () => void
    onRerun: (id: string) => void
    onDeleted: () => void
    /** The run's own page: rename and the job console, and failures said in place. */
    page: boolean
  },
) {
  const { can } = useAuth()
  const { confirm, dialog } = useConfirm()
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<Error>()
  const [renaming, setRenaming] = useState(false)
  const console_ = useJobConsole({ onSuccess: onChanged })
  const finished = diagnosticFinished(run)
  const id = encodeURIComponent(run.id)

  const act = async (verb: string, failure: string, action: () => Promise<void>) => {
    if (busy) return
    setBusy(verb)
    setError(undefined)
    try {
      await action()
      onChanged()
    } catch (err) {
      const reason = err instanceof Error ? err : new Error(String(err))
      if (page) setError(reason)
      else notify.error(failure, reason)
    } finally {
      setBusy(undefined)
    }
  }
  const exportRun = async () => {
    const text = await getText(`/network/diagnostics/${id}/export`)
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }))
    const link = document.createElement("a")
    link.href = url
    link.download = `network-diagnostic-${run.id}.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const verbs: Verb[] = []
  if (finished)
    verbs.push({
      key: "rerun",
      label: "Rerun",
      progressive: "Rerunning",
      icon: RotateClockwise,
      disabled: Boolean(busy),
      run: () =>
        void act("rerun", `Could not rerun ${run.name}`, async () => {
          const next = await post<DiagnosticRun>(`/network/diagnostics/${id}/rerun`, {})
          onRerun(next.id)
        }),
    })
  else
    verbs.push({
      key: "cancel",
      label: run.status === "cancelling" ? "Stopping…" : "Cancel run",
      progressive: "Stopping",
      icon: StopCircle,
      disabled: Boolean(busy) || run.status === "cancelling",
      run: () =>
        void act("cancel", `Could not cancel ${run.name}`, async () => {
          await post(`/network/diagnostics/${id}/cancel`, {})
        }),
    })
  verbs.push({
    key: "export",
    label: "Export JSON",
    icon: Download,
    disabled: Boolean(busy),
    run: () => void act("export", `Could not export ${run.name}`, exportRun),
  })
  if (page) {
    verbs.push({ key: "rename", label: "Rename", icon: Pencil, run: () => setRenaming(true) })
    if (run.jobId)
      verbs.push({
        key: "job",
        label: "Watch job",
        icon: Terminal,
        run: () => void console_.open(run.jobId!),
      })
  }
  if (finished && can("destructive"))
    verbs.push({
      key: "delete",
      label: "Delete",
      icon: Trash,
      danger: true,
      disabled: Boolean(busy),
      run: () =>
        confirm({
          title: "Delete saved run",
          subject: {
            mark: <StateMark glyph={toolGlyph(run)} tone={diagnosticReading(run).tone} size="sm" />,
            name: run.name,
            facts: (
              <span>
                {runTool(run)} · <span className="font-mono">{runRequestLine(run)}</span>
              </span>
            ),
          },
          description: `Delete the retained request and result for ${run.name}.`,
          confirmLabel: "Delete run",
          action: async () => {
            await del(`/network/diagnostics/${id}`)
          },
          onDone: onDeleted,
        }),
    })

  return {
    verbs,
    busy,
    error,
    console: page ? (
      <JobConsole
        job={console_.job}
        lines={console_.lines}
        onDismiss={console_.dismiss}
        onCancel={console_.cancel}
      />
    ) : null,
    dialogs: (
      <>
        {dialog}
        {page && (
          <PromptDialog
            key={run.id}
            open={renaming}
            onOpenChange={setRenaming}
            title="Rename saved run"
            label="Saved run name"
            initial={run.name}
            validate={diagnosticNameProblem}
            verb="Save name"
            hint={
              <span className="block wrap-anywhere">
                {runTool(run)} · {runRequestLine(run)}
              </span>
            }
            onSubmit={async (name) => {
              if (name === run.name) return
              await patch(`/network/diagnostics/${id}`, { name })
              notify.success("Run name saved")
              onChanged()
            }}
          />
        )}
      </>
    ),
  }
}
