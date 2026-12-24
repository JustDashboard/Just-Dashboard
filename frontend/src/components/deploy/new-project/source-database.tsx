"use client"

import { useEffect, useState } from "react"
import { get } from "@/lib/api"
import type { DbDriverInfo } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { DatabaseCreation } from "@/components/database/connect/start"
import { DatabaseReady, type CreatedDatabase } from "@/components/deploy/database-ready"
import { useSessionState } from "@/lib/view-state"

/** Database creation is the same flow as Databases, ending here with its address. */
export function SourceDatabase({ onStep }: { onStep: (step: number) => void }) {
  const [started, setStarted] = useSessionState<{ container: string; engine: string } | undefined>(
    "deploy.new.database.started",
    undefined,
  )
  const [engine, setEngine] = useState("")
  const [created, setCreated] = useState<CreatedDatabase>()
  const [again, setAgain] = useState(false)
  const catalogue = usePoll(
    (signal) => get<DbDriverInfo[]>("/databases/drivers", undefined, signal),
    0,
  )

  // Only a mounted result can advance the page. An address may arrive after
  // the operator has already switched sources.
  useEffect(() => {
    if (created) onStep(3)
  }, [created, onStep])

  if (created) {
    return (
      <DatabaseReady
        created={created}
        onReset={() => {
          setCreated(undefined)
          setStarted(undefined)
          setEngine("")
          setAgain(true)
        }}
      />
    )
  }

  return (
    <DatabaseCreation
      engine={started?.engine ?? engine}
      focusCatalogue={again}
      onChoose={(next) => setEngine(next ?? "")}
      onStep={onStep}
      drivers={catalogue.data}
      driversSettled={!catalogue.loading}
      resume={started}
      onStarted={setStarted}
      showAddress
      onReady={async (connection) => {
        const address = await get<{ url: string; reference?: string }>(
          `/databases/${connection.id}/url`,
          { target: "host" },
        )
        setCreated({ connection, ...address })
      }}
    />
  )
}
