"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useNow } from "@/hooks/use-now"
import { StopCircle, Wrench } from "@/components/icons"
import { errorMessage } from "@/lib/api"
import { duration } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { Segments } from "@/components/segments"
import { FormFact, FormFacts, FormNote, Statement } from "@/components/form"
import { DIALOG_ACTION } from "@/components/discard-guard"
import { Modal } from "@/components/modal"
import { Well } from "@/components/panel"
import { Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import type { Verb } from "@/components/verbs"
import { EngineMark } from "@/components/database/kit"
import { engineFor } from "@/components/database/engine"
import { COMPACT_ROW, CompactList } from "@/components/database/ops/compact-list"
import {
  ChangedPerformanceTarget,
  beforePerformanceWrite,
  readIndexStats,
  readMaintenance,
  readTableStats,
  runMaintenance,
} from "@/components/database/ops/performance-api"
import { useAsk, useReturnFocus } from "@/components/database/ops/performance-parts"
import {
  byAction,
  confirmsFirst,
  locksThroughout,
  maintenanceVerbs,
  targetWords,
  type MaintenanceTarget,
  type MaintenanceVerb,
} from "@/components/database/ops/performance-storage"
import type {
  DbIndexStats,
  DbMaintenanceResult,
  DbTableStats,
  SqliteFile,
} from "@/components/database/ops/performance-types"
import { useDatabase } from "@/components/database/shell/database-context"
import { agree } from "@/components/database/kit/figures"
import { Sweep } from "@/components/loading"

type Run = {
  verb: MaintenanceVerb
  since: number
  state: "running" | "done" | "failed" | "stopped"
  result?: DbMaintenanceResult
  error?: string
}

type Source = DbTableStats | DbIndexStats | SqliteFile

function listed(source: Source | undefined, { schema, table, index }: MaintenanceTarget) {
  if (!table) return true
  if (!source || !("supported" in source) || !source.supported) return false
  const matches = (entry: { schema: string; table: string }) =>
    entry.schema === (schema ?? "") && entry.table === table
  return "tables" in source
    ? !index && source.tables.some(matches)
    : source.indexes.some((entry) => matches(entry) && entry.name === index)
}

function stillOffered(verb: MaintenanceVerb, available: MaintenanceVerb[]) {
  return available.some(
    (now) =>
      now.key === verb.key &&
      now.label === verb.label &&
      now.action.description === verb.action.description &&
      now.action.requires === verb.action.requires &&
      now.action.blocking === verb.action.blocking &&
      now.action.destructive === verb.action.destructive &&
      now.action.readOnly === verb.action.readOnly,
  )
}

const CHANGED = "The maintenance available for this target has changed. Check it again."

/**
 * The engine's maintenance, for the views that offer it.
 *
 * The actions are the server's closed list (`GET /maintenance`): a vacuum on
 * PostgreSQL, an optimize on MySQL, a checkpoint on SQLite. A view asks for
 * the ones that apply to a table, to an index or to the whole database and
 * gets them as verbs, already narrowed to what the role may run and — on a
 * protected connection — to the checks that change nothing.
 *
 * A run is one request held open until the command finishes, so it is drawn
 * as what it is: a dialog that says what is running on what, counts how long
 * it has been, and can stop it — closing the request stops the command on the
 * server. When it ends the dialog holds the statements that ran and the
 * engine's own output. An action that locks what it works on, or can lose
 * rows, is asked about first with the table named.
 *
 * Whichever way a run ends — refused at the question, stopped, finished and
 * closed — the keyboard goes back to the menu or the button that started it.
 */
export function useMaintenance(source: PollState<Source>) {
  const { id, conn, engine, powerTarget, readOnly } = useDatabase()
  const { can } = useAuth()
  // One memory for the question and the run after it: both give the keyboard
  // back to the control that started them.
  const focus = useReturnFocus()
  const { remember, restore } = focus
  const [run, setRun] = useState<Run | null>(null)
  const [checking, setChecking] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const list = usePoll((signal) => readMaintenance(id, signal), 0, [id], {
    enabled: engine.can("maintenance"),
  })
  const actions = list.data?.supported && engine.can("maintenance") ? list.data.actions : undefined
  const ready = Boolean(
    powerTarget &&
    list.data &&
    !list.loading &&
    !list.error &&
    !source.loading &&
    !source.error &&
    source.data,
  )
  const onDone = source.refresh
  const refreshActions = list.refresh

  // Leaving the page closes the request, which stops the command: a vacuum
  // nobody is watching is not left to run on.
  useEffect(() => () => controller.current?.abort(), [])

  const begin = useCallback(
    async (verb: MaintenanceVerb) => {
      if (!ready || controller.current) throw new Error(CHANGED)
      const abort = new AbortController()
      controller.current = abort
      setChecking(true)
      try {
        const current = await beforePerformanceWrite(
          conn,
          powerTarget,
          "maintenance",
          async (signal, server) => {
            const live = engineFor(server)
            if (!live.can("maintenance")) return false
            const { table, index } = verb.request
            if (table && !live.can(index ? "indexStats" : "tableStats")) return false
            const [offered, targets] = await Promise.all([
              readMaintenance(id, signal),
              table ? (index ? readIndexStats : readTableStats)(id, signal) : undefined,
            ])
            return (
              offered.supported &&
              listed(targets, verb.request) &&
              stillOffered(
                verb,
                maintenanceVerbs(offered.actions, verb.request, { can, readOnly: server.readOnly }),
              )
            )
          },
          abort.signal,
        )
        abort.signal.throwIfAborted()
        if (!current) throw new ChangedPerformanceTarget(CHANGED)
      } catch (error) {
        controller.current = null
        if (!abort.signal.aborted) {
          refreshActions()
          onDone()
        }
        throw error
      } finally {
        setChecking(false)
      }
      setRun({ verb, since: Date.now(), state: "running" })
      runMaintenance(id, verb.request, abort.signal)
        .then((result) => {
          setRun((current) =>
            current?.verb === verb ? { ...current, state: "done", result } : current,
          )
          onDone()
        })
        .catch((error: unknown) => {
          setRun((current) =>
            current?.verb !== verb
              ? current
              : abort.signal.aborted
                ? { ...current, state: "stopped" }
                : { ...current, state: "failed", error: errorMessage(error) },
          )
          // A stopped vacuum has still done part of its work.
          if (abort.signal.aborted) onDone()
        })
    },
    [can, conn, id, onDone, powerTarget, ready, refreshActions],
  )

  const { confirm, dialog } = useAsk(
    { source, list, actions, can, readOnly, ready, powerTarget, begin },
    focus,
  )

  const start = useCallback(
    (verb: MaintenanceVerb) => {
      if (!ready || controller.current) return
      if (!confirmsFirst(verb.action)) {
        remember()
        void begin(verb).catch((error: unknown) => {
          notify.error("Could not start maintenance", error)
          restore()
        })
        return
      }
      const on = targetWords(verb.request, engine.nouns.object)
      confirm((now) => {
        const available = maintenanceVerbs(now.actions ?? [], verb.request, now)
        const reason = !now.ready
          ? "Waiting for the server to confirm the maintenance available here."
          : now.powerTarget !== powerTarget ||
              !listed(now.source.data, verb.request) ||
              !stillOffered(verb, available)
            ? CHANGED
            : undefined
        return {
          title: verb.label,
          restsOn: [now.source, now.list],
          held: Boolean(reason),
          subject: {
            mark: <EngineMark engine={engine} size="sm" />,
            name: <span className="font-id">{on}</span>,
            facts: (
              <>
                <FormFact label="Runs">{verb.action.label}</FormFact>
                {verb.action.destructive && <FormFact label="Can lose">rows</FormFact>}
              </>
            ),
          },
          description: reason ?? (
            <>
              <p>{verb.action.description}</p>
              <p className="text-muted-foreground">
                It runs until it finishes. Closing its window, or this page, stops it.
              </p>
            </>
          ),
          confirmLabel: verb.label,
          action: async () => {
            if (reason) throw new Error(reason)
            await now.begin(verb)
            return "reported"
          },
        }
      })
    },
    [begin, confirm, engine, powerTarget, ready, remember, restore],
  )

  /** The verbs for one target, as a row's menu or a header's draws them. */
  const verbsFor = useCallback(
    (target: MaintenanceTarget): Verb[] =>
      maintenanceVerbs(actions ?? [], target, { can, readOnly }).map((verb) => ({
        key: verb.key,
        label: verb.label,
        icon: Wrench,
        run: () => start(verb),
        disabled: !ready || checking,
        danger: verb.action.destructive,
      })),
    [actions, can, checking, readOnly, ready, start],
  )

  const close = () => {
    controller.current?.abort()
    controller.current = null
    setRun(null)
    restore()
  }

  return {
    /** The read of the server's list, for a view that draws the actions and has to say when it could not. */
    list,
    actions,
    disabled: !ready || checking,
    verbsFor,
    start,
    /** The verbs a target has, with the action behind each. */
    forTarget: (target: MaintenanceTarget) =>
      maintenanceVerbs(actions ?? [], target, { can, readOnly }),
    dialogs: (
      <>
        {dialog}
        {run && (
          <MaintenanceRun run={run} onStop={() => controller.current?.abort()} onClose={close} />
        )}
      </>
    ),
  }
}

export type Maintenance = ReturnType<typeof useMaintenance>

/**
 * The action list has no timer. A failed refresh needs a way to ask again
 * even when a previous list is still on screen with its actions disabled.
 */
export function MaintenanceUnread({ maintenance }: { maintenance: Maintenance }) {
  const list = maintenance.list
  if (!list.error) return null
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <FormNote tone="warning" className="min-w-0">
        The maintenance this engine offers could not be read.{" "}
        <span className="wrap-anywhere">{errorMessage(list.error)}</span>
      </FormNote>
      <Button size="xs" variant="outline" onClick={list.refresh}>
        Try again
      </Button>
    </div>
  )
}

/**
 * The actions for one target, each with the engine's own sentence about what
 * it does and what it locks, and the press that runs it. For a surface with
 * room to say it; a row of a table keeps them in its menu.
 */
export function MaintenanceList({
  verbs,
  maintenance,
  on,
}: {
  verbs: MaintenanceVerb[]
  maintenance: Maintenance
  /** What they run on, for each button's name: "public.orders", "the whole database". */
  on: string
}) {
  return (
    <CompactList>
      {byAction(verbs).map((group) => (
        <MaintenanceRow key={group[0].action.id} verbs={group} maintenance={maintenance} on={on} />
      ))}
    </CompactList>
  )
}

/**
 * One action of the list. Where the action has a choice in it — a checkpoint's
 * four modes, a rebuild online or not — the choice is one segmented control
 * on its row rather than a row per answer, each repeating the same sentence.
 */
function MaintenanceRow({
  verbs,
  maintenance,
  on,
}: {
  verbs: MaintenanceVerb[]
  maintenance: Maintenance
  on: string
}) {
  // Where an action can run without holding its lock, that is the answer
  // already chosen: the one that stops the table is a deliberate second press.
  const [chosen, setChosen] = useState(
    () => (verbs.find((entry) => entry.request.options?.concurrently) ?? verbs[0]).key,
  )
  const verb = verbs.find((entry) => entry.key === chosen) ?? verbs[0]
  const action = verb.action
  return (
    <li
      className={cn(
        COMPACT_ROW,
        "@container/action flex flex-wrap items-start gap-x-3 gap-y-2 py-2.5",
      )}
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-body font-medium">
          {action.label}
          {locksThroughout(verb) && <Tag tone="warning">locks while it runs</Tag>}
          {action.destructive && <Tag tone="danger">can lose rows</Tag>}
          {action.readOnly && <Tag>changes nothing</Tag>}
        </p>
        <p className="text-hint leading-relaxed text-pretty text-muted-foreground">
          {action.description}
        </p>
      </div>
      {/* In a narrow list the choice takes the line under the words, so that Run is at the
          same end of every row. */}
      {verbs.length > 1 && (
        <div className="max-w-full min-w-0 @max-lg/action:order-last @max-lg/action:basis-full">
          <Segments
            scrollable
            label={`How to run ${action.label.toLowerCase()}`}
            value={verb.key}
            options={verbs.map((entry) => ({
              value: entry.key,
              label: entry.variant ?? entry.label,
            }))}
            onChange={setChosen}
          />
        </div>
      )}
      <Button
        size="sm"
        variant="outline"
        className="shrink-0"
        aria-label={`${verb.label}: ${on}`}
        disabled={maintenance.disabled}
        onClick={() => maintenance.start(verb)}
      >
        Run
      </Button>
    </li>
  )
}

function MaintenanceRun({
  run,
  onStop,
  onClose,
}: {
  run: Run
  onStop: () => void
  onClose: () => void
}) {
  const { engine } = useDatabase()
  const on = targetWords(run.verb.request, engine.nouns.object)
  const running = run.state === "running"
  const result = run.result
  return (
    <Modal
      open
      // While it runs the dialog is the command: it is closed with Stop, so a
      // press outside it does not end a vacuum by accident.
      onOpenChange={(open) => !open && !running && onClose()}
      size="lg"
      initialFocus="body"
      title={run.verb.label}
      description={`${run.verb.label} on ${on}`}
      footer={
        running ? (
          <>
            <FormNote className="mr-auto">
              One request, held until the command ends. Stop closes it.
            </FormNote>
            <Button variant="outline" className={DIALOG_ACTION} onClick={onStop}>
              <StopCircle />
              Stop
            </Button>
          </>
        ) : (
          <Button variant="outline" className={DIALOG_ACTION} onClick={onClose}>
            Close
          </Button>
        )
      }
    >
      <div className="space-y-4">
        <div className="flex min-w-0 items-center gap-3">
          <EngineMark engine={engine} size="sm" />
          <div className="min-w-0 space-y-0.5">
            <p className="truncate font-id text-body font-medium">{on}</p>
            <FormFacts>
              <FormFact label="Action">{run.verb.action.label}</FormFact>
              {result && <FormFact label="Took">{result.duration}</FormFact>}
            </FormFacts>
          </div>
        </div>

        <div role="status" className="space-y-3">
          {running ? (
            <div className="space-y-2">
              <p className="flex items-center gap-2 text-body">
                <TextShimmer>Running…</TextShimmer>
                <Elapsed since={run.since} />
              </p>
              <Sweep rounded className="h-0.5" />
            </div>
          ) : run.state === "stopped" ? (
            <Notice title="Stopped">
              <p>
                The request was closed, and the engine stops the command when it sees that. What it
                had done up to then is undone or kept as the engine does for any cancelled
                statement.
              </p>
            </Notice>
          ) : run.state === "failed" ? (
            <Notice tone="danger" title="The engine refused">
              <p className="wrap-anywhere">{run.error}</p>
            </Notice>
          ) : result ? (
            <Status
              verdict={result.ok ? "ok" : "warning"}
              label={
                result.ok ? "Finished" : "Finished, and reported a problem — see its output below"
              }
            />
          ) : null}
        </div>

        {result && (
          <>
            <Statement
              label={agree(result.statements.length, "Statement", "Statements")}
              sql={result.statements.join("\n")}
              placeholder="The engine was sent no statement."
            />
            <div className="space-y-1.5">
              <p className="eyebrow">Output</p>
              {result.output.length > 0 ? (
                <Well className="max-h-72 overflow-auto text-hint leading-relaxed whitespace-pre-wrap">
                  {result.output.join("\n")}
                </Well>
              ) : (
                <FormNote>The engine printed nothing for this command.</FormNote>
              )}
              {result.outputTruncated && (
                <FormNote>The engine printed more; the first 500 lines are kept.</FormNote>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}

/** How long the run has been going, counted by the second. Not announced: it changes every second. */
function Elapsed({ since }: { since: number }) {
  const now = useNow()
  return (
    <span aria-hidden className="numeric text-muted-foreground">
      {duration(Math.max(0, (now - since) / 1000))}
    </span>
  )
}
