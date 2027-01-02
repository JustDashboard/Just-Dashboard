"use client"

import { FormFact } from "@/components/form"
import { DiscardDialog } from "@/components/discard-guard"
import { DialogSubject } from "@/components/modal"
import type { ChangeCounts } from "@/components/database/grid"
import { EngineMark } from "@/components/database/kit"
import { useDatabase } from "@/components/database/shell/database-context"
import { changeSummary } from "@/components/database/data/rows"

/**
 * Asked before staged edits are left behind: another table, another page of
 * this one, another sort or filter, a refresh, a link out of the editor.
 *
 * Every one of those takes away the rows the edits were made on, so the
 * reader chooses — go back to them, read what they would do, or let them go
 * and carry on to where they were heading. Nothing is discarded by closing
 * the dialog: Escape and the corner are "keep editing".
 */
export function LeaveGuard({
  open,
  table,
  counts,
  heading,
  onStay,
  onReview,
  onDiscard,
}: {
  open: boolean
  table: string
  counts: ChangeCounts
  /** Where the reader was going: "Opening orders", "Turning the page". */
  heading: string
  onStay: () => void
  /** Stay, and open the statements the set would run. Absent when the set cannot be sent. */
  onReview?: () => void
  onDiscard: () => void
}) {
  const { engine } = useDatabase()
  return (
    <DiscardDialog
      open={open}
      onStay={onStay}
      title="Unapplied changes"
      description="This table has staged changes that have not been applied"
      onReview={onReview}
      discard="Discard and go on"
      subject={
        <DialogSubject
          mark={<EngineMark engine={engine} size="sm" />}
          name={table}
          mono
          facts={
            <>
              <FormFact label="Staged">{changeSummary(counts)}</FormFact>
            </>
          }
        />
      }
      onDiscard={onDiscard}
    >
      {heading} leaves the rows these changes were made on. They have not been written to the
      database; going on throws them away.
    </DiscardDialog>
  )
}
