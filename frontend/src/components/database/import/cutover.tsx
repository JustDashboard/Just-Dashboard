"use client"

import { useState } from "react"
import { ApiError, errorMessage, post } from "@/lib/api"
import type { Job } from "@/lib/types"
import { FormFact, FormNote, OptionList, OptionRow } from "@/components/form"
import { TaskDialog, databaseSubject } from "@/components/database/ops/settings-dialog"
import { type importStage, lagWords } from "@/components/database/import/model"
import type { DbImportLive } from "@/components/database/import/types"
import { useDatabase } from "@/components/database/shell/database-context"

/**
 * The cutover: wait for the target to apply everything the source has written,
 * put the sequences where the source's are, and take the subscription away.
 *
 * It can only wait for what was written before it began, so the one thing it
 * asks is whether the writes have stopped. The source is not changed, and an
 * application can be pointed at the new database as soon as the job ends.
 */
export function CutoverDialog({
  live,
  stage,
  onStarted,
  onRunning,
  onClose,
}: {
  live: DbImportLive
  stage: ReturnType<typeof importStage>
  onStarted: (job: Job) => void
  onRunning: (jobId: string) => void
  onClose: () => void
}) {
  const { id, conn, engine } = useDatabase()
  const imp = live.import
  const [stopped, setStopped] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string>()

  const run = async () => {
    if (!stopped || !stage.ready || busy) return
    setBusy(true)
    setRefusal(undefined)
    try {
      onStarted(
        await post<Job>(`/databases/${id}/imports/${imp.id}/cutover`, { writesStopped: true }),
      )
    } catch (err) {
      if (err instanceof ApiError && err.code === "transfer_running" && err.resource) {
        onRunning(err.resource)
        return
      }
      setRefusal(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <TaskDialog
      title="Cut over"
      description={`Cut ${imp.database} over from ${imp.source.address}`}
      subject={databaseSubject(
        conn,
        engine,
        <>
          <FormFact label="Into" mono>
            {imp.database}
          </FormFact>
          <FormFact label="From" mono>
            {imp.source.database && `${imp.source.database} on `}
            {imp.source.address}
          </FormFact>
          <FormFact label="Behind">{lagWords(live.lag)}</FormFact>
        </>,
      )}
      dirty={stopped}
      busy={busy}
      refusal={refusal}
      note={stage.ready ? "The source data stays in place." : stage.note || "The import has ended."}
      command="Cut over"
      disabled={!stopped || !stage.ready}
      onRun={() => void run()}
      onClose={onClose}
    >
      <FormNote>
        Stop writes to the source database first. Changes made after cutover starts may be missed.
        Keep the application stopped or in maintenance until you point it at {imp.database}.
      </FormNote>
      <FormNote>
        Other databases on the same server can keep the live lag above zero. Cutover records the
        source’s WAL position once and waits up to 15 minutes for {imp.database} to reach it. If the
        wait times out, replication stays in place and you can try again.
      </FormNote>
      <OptionList>
        <OptionRow
          title="Nothing is writing to the source any more"
          checked={stopped}
          onCheckedChange={setStopped}
        />
      </OptionList>
    </TaskDialog>
  )
}
