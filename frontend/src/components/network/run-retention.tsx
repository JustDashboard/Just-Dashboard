"use client"

import { useConfirm } from "@/components/confirm-dialog"
import { Field, FieldRow } from "@/components/form"
import { Modal } from "@/components/modal"
import { ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useEdits } from "@/hooks/use-edits"
import { put } from "@/lib/api"
import { typed } from "@/lib/edits"
import { plural } from "@/lib/format"
import type { PollState } from "@/hooks/use-poll"
import { diagnosticRetentionProblem, type DiagnosticRetention } from "@/lib/network/diagnostics"

/** The policy as the identity line says it: "keeps 100 for 7 days". */
export function retentionWords(policy: DiagnosticRetention) {
  const hours = policy.maxAgeHours
  const span = hours % 24 === 0 ? plural(hours / 24, "day") : plural(hours, "hour")
  return `keeps ${policy.maxRuns} finished for ${span}`
}

/**
 * How many finished runs are kept and for how long: a small form, so a
 * dialog (it was a disclosure under the list). Shrinking either erases
 * records at once, so saving asks first; running records are never erased.
 *
 * A field nobody typed in follows the policy, on screen and in what is sent:
 * the server takes both limits at once, and the other one may have been
 * changed since this page read it.
 */
export function RetentionDialog({
  open,
  onOpenChange,
  read,
  onChanged,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  read: PollState<DiagnosticRetention>
  onChanged: () => void
}) {
  if (open && read.data)
    return (
      <RetentionEditor
        policy={read.data}
        read={read}
        onOpenChange={onOpenChange}
        onChanged={() => {
          onChanged()
          onOpenChange(false)
        }}
      />
    )
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Retention policy">
      {read.error ? (
        <ErrorState error={read.error} onRetry={read.refresh} />
      ) : (
        <LoadingRows rows={2} />
      )}
    </Modal>
  )
}

const fieldsOf = (policy: DiagnosticRetention) => ({
  runs: String(policy.maxRuns),
  hours: String(policy.maxAgeHours),
})

function RetentionEditor({
  policy,
  read,
  onOpenChange,
  onChanged,
}: {
  policy: DiagnosticRetention
  /** For the policy as the server has it when the change is sent. */
  read: PollState<DiagnosticRetention>
  onOpenChange: (open: boolean) => void
  onChanged: () => void
}) {
  const { draft, edits, changes, set } = useEdits(fieldsOf(policy))
  const { runs, hours } = draft
  /** What was typed, over the policy as it is then. */
  const over = (now: DiagnosticRetention) => {
    const fields = { ...fieldsOf(now), ...typed(edits) }
    return { maxRuns: Number(fields.runs), maxAgeHours: Number(fields.hours) }
  }
  const { confirm, dialog } = useConfirm(read, policy)
  const problem = diagnosticRetentionProblem(runs, hours)
  return (
    <Modal
      open
      onOpenChange={onOpenChange}
      title="Retention policy"
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={changes === 0 || Boolean(problem)}
            onClick={() =>
              confirm((policy) => {
                const { maxRuns, maxAgeHours } = over(policy)
                return {
                  title: "Change diagnostic retention",
                  description: `Keep up to ${plural(maxRuns, "finished run")} for ${plural(maxAgeHours, "hour")}. Finished runs beyond either limit will be erased immediately. Running records remain available.`,
                  confirmLabel: "Save retention",
                  action: async () => {
                    await put("/network/diagnostics/policy", over(await read.fresh()))
                  },
                  onDone: onChanged,
                }
              })
            }
          >
            Save retention
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-body text-muted-foreground">
          Now {retentionWords(policy)}. Running records are kept whatever the limits.
        </p>
        <FieldRow>
          <Field label="Finished runs to retain" htmlFor="retain-runs">
            <Input
              id="retain-runs"
              inputMode="numeric"
              value={runs}
              onChange={(event) => set({ runs: event.target.value })}
            />
          </Field>
          <Field label="Retention hours" htmlFor="retain-hours">
            <Input
              id="retain-hours"
              inputMode="numeric"
              value={hours}
              onChange={(event) => set({ hours: event.target.value })}
            />
          </Field>
        </FieldRow>
        {problem && (
          <p role="alert" className="text-hint text-destructive">
            {problem}
          </p>
        )}
        {dialog}
      </div>
    </Modal>
  )
}
