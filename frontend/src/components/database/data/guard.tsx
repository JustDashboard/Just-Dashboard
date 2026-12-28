"use client"

import { useEffect } from "react"
import { guardLinks } from "@/lib/link-guard"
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

/** The browser's own question before a reload or a closed tab loses staged edits. */
export function useUnloadGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault()
    }
    window.addEventListener("beforeunload", ask)
    return () => window.removeEventListener("beforeunload", ask)
  }, [dirty])
}

/**
 * Catches a press on a link that leads out of the table editor while edits
 * are staged, before the router acts on it, and hands the address over so the
 * reader can be asked first.
 *
 * The App Router cannot be told to wait: once a link's own handler has run
 * the page is gone. A capture listener on the document runs before it. Links
 * that stay on this page — another table, a foreign key — are not caught here:
 * they change the address, and the editor asks when it sees that.
 */
export function useLinkGuard(active: boolean, onLeave: (href: string) => void) {
  useEffect(() => {
    if (!active) return
    return guardLinks(
      (to) => to.origin === window.location.origin && to.pathname !== window.location.pathname,
      onLeave,
    )
  }, [active, onLeave])
}
