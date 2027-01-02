"use client"

import { useId, useState } from "react"
import { Plus, RotateCounterClockwise, Warning } from "@/components/icons"
import { ApiError, errorMessage, post } from "@/lib/api"
import { bytes, relativeTime } from "@/lib/format"
import type { Job } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { ChoiceCard, ChoiceGrid } from "@/components/choice-card"
import type { ConfirmRequest } from "@/components/confirm-dialog"
import { Field, FormFact, OptionList, OptionRow } from "@/components/form"
import { Notice } from "@/components/state"
import { Input } from "@/components/ui/input"
import { EngineGlyph, EngineMark } from "@/components/database/kit"
import {
  holdsWords,
  newDatabaseProblem,
  originWord,
  restoreEffect,
  restoreReach,
} from "@/components/database/ops/backups-model"
import type {
  DbBackupFile,
  DbDumpSupport,
  DbRestoreRequest,
} from "@/components/database/ops/backups-types"
import { TaskDialog } from "@/components/database/ops/settings-dialog"
import { useDatabase } from "@/components/database/shell/database-context"
import { agree } from "@/components/database/kit/figures"

type Target = "this" | "new"

/** What a dump is, as the facts under its name. */
export function DumpFacts({ file, compact = false }: { file: DbBackupFile; compact?: boolean }) {
  const { engine } = useDatabase()
  const contents = holdsWords(file, engine.nouns, engine.can("dumpDatabases"))
  return (
    <>
      <FormFact label="Taken">{relativeTime(file.takenAt)}</FormFact>
      <FormFact label="Size">{bytes(file.size)}</FormFact>
      {!compact && <FormFact label="Written by">{file.tool ?? file.format}</FormFact>}
      {contents && <FormFact label="Holds">{contents}</FormFact>}
    </>
  )
}

// The inline mark keeps the entire destination visible. A choice with a
// separate logo clamps its description to two lines.
function CurrentDatabaseMark({ className }: { className?: string }) {
  const { engine } = useDatabase()
  return <EngineGlyph engine={engine} className={className} />
}

/**
 * Restore one dump: where it goes, and what happens to what is there.
 *
 * The target is the first thing said. Over this database, the dump replaces
 * what the database holds — so a dump of the database as it is now is taken
 * first unless the reader says otherwise, and the restore is confirmed with
 * the database named before anything runs. Into a new database nothing that
 * exists is touched, and the command runs as it stands.
 *
 * On a server that numbers its databases a dump goes back to the numbers it
 * was taken from, whichever one this connection is on. A dump that reaches a
 * number that is not the connection's own is therefore never the target the
 * dialog opens on: the reader presses it, having read which numbers it writes.
 *
 * The restore itself is a job on the server; the dialog only begins it.
 */
export function RestoreDump({
  file,
  options,
  confirm,
  onStarted,
  onRunning,
  onClose,
}: {
  file: DbBackupFile
  options: DbDumpSupport
  confirm: (request: ConfirmRequest) => void
  onStarted: (job: Job, into: { newDatabase?: string }) => void
  onRunning: (jobId: string) => void
  onClose: () => void
}) {
  const { id, conn, engine } = useDatabase()
  const { can } = useAuth()
  const field = useId()
  // A server that numbers its databases puts every key back where it came from.
  const numbered = options.databases
  const reach = restoreReach(file, conn.database)
  // The dump writes into a number that is not this connection's, or does not say which it holds.
  const wide = numbered && (reach.others.length > 0 || reach.numbers.length === 0)
  // Only a dump of one numbered database can be loaded into another number.
  const canNew =
    options.newDatabase &&
    engine.can("restoreNewDatabase") &&
    can("system.admin") &&
    (!numbered || reach.numbers.length === 1)
  const [target, setTarget] = useState<Target | undefined>(wide ? undefined : "this")
  const [name, setName] = useState("")
  const [dumpFirst, setDumpFirst] = useState(true)
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string>()

  const own = Number(conn.database || "0")
  const holdsOwn = reach.numbers.some((one) => Number(one) === own)
  const here = numbered ? reach.here : conn.database || conn.name
  const hold = numbered && reach.several ? "hold" : "holds"
  const beyond =
    numbered && reach.others.length > 0
      ? `${agree(reach.others.length, "db", "databases")} ${reach.others.join(", ")}`
      : ""
  // What a reader has to know before a dump goes anywhere but this connection's own number.
  const reachWords = !beyond
    ? "A restore writes every key back to the number it came from, whichever those are."
    : holdsOwn
      ? `It also holds ${beyond}, and a restore writes every key back to the number it came from: it cannot be held to one of them. For db ${own} alone, take a dump of only that database and restore that.`
      : `It holds ${beyond}, and a restore writes every key back to the number it came from.`
  const problem =
    target === "new" ? newDatabaseProblem(name, { numbered, current: conn.database }) : undefined

  const send = async (body: DbRestoreRequest, into: { newDatabase?: string }) => {
    try {
      onStarted(await post<Job>(`/databases/${id}/restore`, body), into)
    } catch (err) {
      if (err instanceof ApiError && err.code === "transfer_running" && err.resource) {
        onRunning(err.resource)
        return
      }
      throw err
    }
  }

  const run = async () => {
    if (target === "new") {
      const database = name.trim()
      setBusy(true)
      setRefusal(undefined)
      try {
        await send(
          { file: file.file, target: { newDatabase: database } },
          { newDatabase: database },
        )
      } catch (err) {
        setRefusal(errorMessage(err))
        setBusy(false)
      }
      return
    }
    // Over what is there: asked once more, with the database named.
    onClose()
    confirm({
      title: `Restore over ${here}`,
      confirmLabel: "Restore",
      subject: {
        mark: <EngineMark engine={engine} size="sm" />,
        name: conn.name,
        facts: (
          <>
            <FormFact label="Into" mono>
              {here}
            </FormFact>
            <FormFact label="From" mono>
              {file.file}
            </FormFact>
          </>
        ),
      },
      description: (
        <>
          <p>
            Replaces what <b>{here}</b> {hold} with the dump taken {relativeTime(file.takenAt)}.{" "}
            {restoreEffect(file)}
          </p>
          {beyond && (
            <p>
              <b>
                It writes into {beyond}, which {agree(reach.others.length, "is", "are")} not the
                database this connection is on.
              </b>{" "}
              Whatever else uses those numbers gets the dump&rsquo;s keys back.
            </p>
          )}
          <p>
            {dumpFirst
              ? "A dump of the database as it is now is taken first and kept with the others; if that dump fails, nothing is restored."
              : "No dump of the database as it is now is taken first: what it holds now is gone once this runs."}
          </p>
        </>
      ),
      action: async () => {
        await send({ file: file.file, target: "this", dumpFirst }, {})
        return "reported"
      },
    })
  }

  return (
    <TaskDialog
      title="Restore a dump"
      description={`Restore ${file.file} on ${conn.name}`}
      size="lg"
      subject={{
        mark: <EngineMark engine={engine} size="sm" />,
        name: <span className="font-mono">{file.file}</span>,
        facts: (
          <>
            <DumpFacts file={file} compact />
            {originWord(file.origin) && (
              <FormFact label="Origin">{originWord(file.origin)}</FormFact>
            )}
          </>
        ),
      }}
      dirty={name.trim() !== "" || target !== (wide ? undefined : "this") || !dumpFirst}
      busy={busy}
      refusal={refusal}
      note={
        target === "new"
          ? `Restore into a new database on ${conn.name}. If the destination is in use, the restore stops.`
          : target === "this"
            ? `Review replacing ${here} on ${conn.name} before restoring.`
            : undefined
      }
      command={target === "new" ? "Restore" : "Continue"}
      commandIcon={RotateCounterClockwise}
      disabled={target === undefined || Boolean(problem)}
      onRun={() => void run()}
      onClose={onClose}
    >
      {(canNew || wide) && (
        <ChoiceGrid columns={canNew ? 2 : "fill"} mode="single" label="Restore destination">
          <ChoiceCard
            selected={target === "this"}
            onClick={() => {
              setTarget("this")
              setRefusal(undefined)
            }}
            mark={CurrentDatabaseMark}
            verb={`Restore to ${here}`}
            title={numbered ? "Original location" : "Current database"}
            description={<span className="font-mono wrap-anywhere">{here}</span>}
          />
          {canNew && (
            <ChoiceCard
              selected={target === "new"}
              onClick={() => {
                setTarget("new")
                setRefusal(undefined)
              }}
              mark={Plus}
              verb={numbered ? "Choose an empty database" : "Create a new database"}
              title={numbered ? "Empty database" : "New database"}
              description={numbered ? "Use an unused number" : "Create on this server"}
            />
          )}
        </ChoiceGrid>
      )}

      {wide && target !== "this" && (
        <Notice
          tone="warning"
          icon={Warning}
          title={
            !beyond
              ? "This dump does not say which numbered databases it holds"
              : holdsOwn
                ? `This dump extends beyond db ${own}`
                : `This dump comes from outside db ${own}`
          }
        >
          {reachWords}
        </Notice>
      )}

      {target === "new" ? (
        <Field
          label={numbered ? "Database number" : "Database name"}
          htmlFor={field}
          hint={
            numbered
              ? "Choose a number with no existing keys."
              : "Use an unused name with letters, digits and underscores."
          }
          error={name.trim() ? problem : undefined}
        >
          <Input
            id={field}
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setRefusal(undefined)
            }}
            inputMode={numbered ? "numeric" : undefined}
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
          />
        </Field>
      ) : target === "this" ? (
        <>
          <Notice tone="warning" icon={Warning} title={`Restore over ${here}`}>
            {wide && `${reachWords} `}
            {restoreEffect(file)}
          </Notice>
          <OptionList>
            <OptionRow
              title="Take a safety dump first"
              hint={
                dumpFirst
                  ? "If the dump fails, the restore stops."
                  : "No backup will be taken before restoring."
              }
              checked={dumpFirst}
              onCheckedChange={setDumpFirst}
            />
          </OptionList>
        </>
      ) : null}
    </TaskDialog>
  )
}
