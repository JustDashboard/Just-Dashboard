"use client"

import { useId } from "react"
import { SidePanelFooter } from "@/components/side-panel"
import { Button } from "@/components/ui/button"

/**
 * The footer is portalled out of the form by the sheet. Keep its submit
 * target and the rule it describes together, whichever page opened it.
 */
export function RuleEditor({
  editing,
  sentence,
  saving,
  onSave,
  onCancel,
  noValidate,
  children,
}: {
  editing: boolean
  sentence: React.ReactNode
  saving: boolean
  onSave: () => void
  onCancel: () => void
  noValidate?: boolean
  children: React.ReactNode
}) {
  const formId = useId()
  return (
    <form
      data-slot="rule-editor"
      id={formId}
      className="flex flex-col gap-6"
      noValidate={noValidate}
      onSubmit={(event) => {
        event.preventDefault()
        onSave()
      }}
    >
      {children}
      <SidePanelFooter>
        <p className="mr-auto min-w-0 basis-full text-hint text-muted-foreground sm:flex-1 sm:basis-0">
          {sentence}
        </p>
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" form={formId} pending={saving}>
          {editing ? "Save alert" : "Add alert"}
        </Button>
      </SidePanelFooter>
    </form>
  )
}
