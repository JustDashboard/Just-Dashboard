"use client"

import { CloudDownload, Cross, Stop } from "@/components/icons"
import { FlowActions, FlowPanel, FlowPanelBody, FlowPanelHeader } from "@/components/flow"
import { FormNote } from "@/components/form"
import { Meter } from "@/components/meter"
import { Notice } from "@/components/state"
import { Status, StatusDot } from "@/components/status-dot"
import { BorderBeam } from "@/components/ui/border-beam"
import { Button } from "@/components/ui/button"
import {
  type importStage,
  copyShare,
  importTitle,
  progressWords,
  statusWords,
  tableLine,
  tableStateTone,
  tableStateWords,
} from "@/components/database/import/model"
import { Piece, ReplicationFacts } from "@/components/database/import/replication-facts"
import type { DbImportLive } from "@/components/database/import/types"

// An enlarged label or the destination name can outgrow even a row of its own.
const action = "h-auto min-h-(--control-h) max-w-full wrap-anywhere whitespace-normal"

/**
 * The third step, and the fourth: an import under way. What it shows is what
 * the two servers say, read again every couple of seconds — the target's
 * account of each table's copy, the source's of how far behind the target is —
 * and the one thing to do next: cut over once every table is in, open the
 * database once it is whole, or start again from why it failed.
 *
 * A stream has no cutover: it is one job with a progress bar, and the page
 * leads to the database when it ends.
 */
export function RunStep({
  live,
  stage,
  mayAct,
  mayStop,
  busy,
  onCutover,
  onStopReplication,
  onStopJob,
  onOpen,
  onForget,
  onNew,
}: {
  live: DbImportLive
  stage: ReturnType<typeof importStage>
  /** The role may cut over, stop a replication and forget an import. */
  mayAct: boolean
  /** The role may stop the job (`service.control`). */
  mayStop: boolean
  busy: boolean
  onCutover: () => void
  onStopReplication: () => void
  onStopJob: () => void
  /** Absent where the engine has no way to open a database of this server. */
  onOpen?: () => void
  onForget: () => void
  onNew: () => void
}) {
  const imp = live.import
  const { word, tone } = statusWords(imp.status)
  const subscription = live.subscription
  const share = copyShare(live)
  const running = imp.status === "running"
  const cutting = imp.status === "cutting"
  const replicating = imp.mode === "replication" && (imp.status === "replicating" || cutting)

  return (
    <div className="relative">
      <FlowPanel aria-label={importTitle(imp)} aria-busy={running || cutting} className="min-w-0">
        <FlowPanelHeader title={importTitle(imp)} actions={<Status tone={tone} label={word} />} />
        <FlowPanelBody className="space-y-4">
          {imp.status === "failed" && (
            <Notice tone="danger" title="It stopped">
              <span className="break-words whitespace-pre-wrap">
                {imp.detail || "The job did not finish."}
              </span>
            </Notice>
          )}
          {imp.status === "cancelled" && (
            <Notice title="It was stopped">
              <span className="break-words whitespace-pre-wrap">
                {imp.mode === "stream" ? "The copy stopped." : "Replication stopped."}
                {imp.detail ? ` ${imp.detail}` : ""} {imp.database} still holds what was copied.
              </span>
            </Notice>
          )}
          {imp.status === "done" && (
            <Notice tone="success" title={`${imp.database} is on this server`}>
              {imp.detail ||
                (imp.mode === "replication"
                  ? "It no longer follows the source."
                  : "The import finished.")}
            </Notice>
          )}
          {imp.status === "replicating" && imp.detail && (
            <Notice tone="warning" title="The last cutover did not finish">
              <span className="wrap-anywhere whitespace-pre-wrap">{imp.detail}</span>
            </Notice>
          )}
          {live.sourceError && replicating && (
            <Notice tone="warning" title="The source did not answer">
              <span className="break-words whitespace-pre-wrap">{live.sourceError}</span>
            </Notice>
          )}

          {imp.mode === "stream" && running && (
            <div className="space-y-2">
              <Meter value={share ?? 0} label="Copied" />
              <p className="numeric text-body" aria-live="polite">
                {progressWords(live.progress)
                  .split(" · ")
                  .map((part, index) =>
                    index === 0 ? <span key={part}>{part}</span> : <Piece key={part}>{part}</Piece>,
                  )}
              </p>
              {live.progress?.table && (
                <FormNote className="truncate font-id">
                  Last finished: {live.progress.table}
                </FormNote>
              )}
            </div>
          )}

          {/* Said from the first moment of a replication, before there is a
              subscription to read, so the step keeps its shape when one
              appears. */}
          {imp.mode === "replication" && (running || (replicating && subscription)) && (
            <ReplicationFacts live={live} />
          )}
          {imp.mode === "replication" && running && !subscription && (
            <FormNote>
              Making {imp.database}, copying its structure, publishing on the source and
              subscribing. The copy of the rows starts when the subscription exists.
            </FormNote>
          )}

          {replicating && subscription && (
            <>
              <ul aria-label="Tables" className="max-h-72 divide-y divide-hairline overflow-y-auto">
                {subscription.tables.map((table) => (
                  <li
                    key={`${table.schema}.${table.name}`}
                    className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-body"
                  >
                    <StatusDot tone={tableStateTone(table.state)} />
                    <span className="min-w-0 flex-1 basis-24 font-id wrap-anywhere">
                      {tableLine(table)}
                    </span>
                    {table.state === "copying" && table.rowsCopied >= 0 && (
                      <span className="numeric text-hint text-muted-foreground">
                        {table.rowsCopied.toLocaleString()} rows
                      </span>
                    )}
                    <span className="ml-auto text-right text-hint text-muted-foreground">
                      {tableStateWords(table.state)}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </FlowPanelBody>

        {running && (
          <FlowActions note={stage.note}>
            <Button
              className={action}
              variant="outline"
              disabled={!mayStop || !imp.job}
              onClick={onStopJob}
            >
              <Stop />
              Stop
            </Button>
          </FlowActions>
        )}
        {replicating && (
          <FlowActions
            note={
              mayAct || !stage.ready
                ? stage.note
                : "An administrator with write access can cut over."
            }
            secondary={
              mayAct && (
                <Button
                  className={action}
                  variant="outline"
                  disabled={busy || cutting}
                  onClick={onStopReplication}
                >
                  <Cross />
                  Stop replicating
                </Button>
              )
            }
          >
            <Button
              className={action}
              disabled={!mayAct || !stage.ready || busy}
              pending={cutting}
              onClick={onCutover}
            >
              Cut over…
            </Button>
          </FlowActions>
        )}
        {imp.status === "done" && (
          <FlowActions
            secondary={
              mayAct && (
                <>
                  <Button className={action} variant="ghost" disabled={busy} onClick={onForget}>
                    Forget this import
                  </Button>
                  {onOpen && (
                    <Button className={action} variant="outline" onClick={onNew}>
                      Another import
                    </Button>
                  )}
                </>
              )
            }
          >
            {onOpen ? (
              <Button className={action} pending={busy} onClick={onOpen}>
                <CloudDownload />
                Open {imp.database}
              </Button>
            ) : (
              <Button className={action} disabled={!mayAct} onClick={onNew}>
                Another import
              </Button>
            )}
          </FlowActions>
        )}
        {(imp.status === "failed" || imp.status === "cancelled") && (
          <FlowActions
            secondary={
              mayAct && (
                <Button className={action} variant="ghost" disabled={busy} onClick={onForget}>
                  Forget this import
                </Button>
              )
            }
          >
            <Button className={action} disabled={!mayAct} onClick={onNew}>
              Start another
            </Button>
          </FlowActions>
        )}
      </FlowPanel>
      {(running || cutting) && (
        // Clipped to the frame: the light's own box is wider than the edge it
        // lights, and on a phone it reached past the page and scrolled it.
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 overflow-hidden rounded-group"
        >
          <BorderBeam size={96} duration={4} />
        </span>
      )}
    </div>
  )
}
