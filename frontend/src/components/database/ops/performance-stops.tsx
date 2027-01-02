"use client"

import { useAuth } from "@/hooks/use-auth"
import type { PollState } from "@/hooks/use-poll"
import type { ConfirmRequest } from "@/components/confirm-dialog"
import { FormFact } from "@/components/form"
import { Well } from "@/components/panel"
import { EngineMark } from "@/components/database/kit"
import { engineFor } from "@/components/database/engine"
import { sameStop, type StopSubject } from "@/components/database/ops/performance-activity"
import {
  ChangedPerformanceTarget,
  beforePerformanceWrite,
  cancelStatement,
  endSession,
  readActivity,
  readLocks,
} from "@/components/database/ops/performance-api"
import { useAsk } from "@/components/database/ops/performance-parts"
import type { DbActivityResponse, DbLocks } from "@/components/database/ops/performance-types"
import { useDatabase } from "@/components/database/shell/database-context"

/**
 * The two ways of stopping a session, for the views that list sessions and
 * the one that draws who blocks whom.
 *
 * Cancelling stops the statement and keeps the session; terminating ends the
 * session, which is the only thing that frees the locks of one that is idle
 * inside a transaction. Both are removals on the server's side, so both are a
 * confirmation that names the session, and both are drawn only for a role
 * that may remove things, on an engine that can do it. They change no data,
 * so a protected connection keeps them: a runaway statement on production is
 * exactly what an operator needs to be able to stop.
 */
export function useStops(activity: PollState<DbActivityResponse>, locks?: PollState<DbLocks>) {
  const { conn, engine, powerTarget } = useDatabase()
  const { can } = useAuth()
  const ready = Boolean(
    powerTarget &&
    (!engine.can("sessions") || (!activity.loading && !activity.error && activity.data)) &&
    (!locks || (!locks.loading && !locks.error && locks.data)),
  )
  const supported = locks ? locks.data?.supported : activity.data?.supported
  const may = ready && Boolean(supported) && can("destructive")
  const allowed = { cancel: may && engine.can("cancel"), kill: may && engine.can("kill") }
  const { confirm, dialog } = useAsk({ activity, locks, powerTarget, ready, allowed })
  const refresh = () => {
    locks?.refresh()
    activity.refresh()
  }

  const subject = (session: StopSubject): ConfirmRequest["subject"] => ({
    mark: <EngineMark engine={engine} size="sm" />,
    name: (
      <>
        Session <span className="font-id">{session.pid}</span>
      </>
    ),
    facts: (
      <>
        {session.user && <FormFact label="As">{session.user}</FormFact>}
        {session.application && <FormFact label="From">{session.application}</FormFact>}
        <FormFact label="On">{conn.name}</FormFact>
      </>
    ),
  })

  const stop = (session: StopSubject, action: "cancel" | "terminate") => {
    const cancel = action === "cancel"
    const capability = cancel ? "cancel" : "kill"
    const changed = cancel
      ? "This statement is no longer running on the same session. Check the sessions again."
      : "This session is no longer available to terminate. Check the sessions again."

    confirm((now) => {
      const reason = !now.ready
        ? "Waiting for the server to confirm the session."
        : now.powerTarget !== powerTarget ||
            !now.allowed[capability] ||
            !sameStop(session, action, now.activity.data, now.locks?.data)
          ? changed
          : undefined
      return {
        title: cancel ? "Cancel statement" : "Terminate session",
        subject: subject(session),
        restsOn: now.locks ? [now.activity, now.locks] : now.activity,
        held: Boolean(reason),
        description: reason ? (
          <p>{reason}</p>
        ) : cancel ? (
          <>
            <p>
              The statement stops and what it had done is rolled back. The session stays connected,
              and its application is told the statement was cancelled.
            </p>
            {session.query && (
              <Well className="max-h-32 overflow-auto text-hint whitespace-pre-wrap">
                {session.query}
              </Well>
            )}
          </>
        ) : (
          <p>
            The server ends this session: its statement stops, its open transaction is rolled back
            and the locks it holds are released. An application that reconnects will come back.
          </p>
        ),
        confirmLabel: cancel ? "Stop the statement" : "Terminate session",
        action: async () => {
          if (reason) throw new Error(reason)
          const current = await beforePerformanceWrite(
            conn,
            powerTarget,
            "activity",
            async (signal, server) => {
              const live = engineFor(server)
              if (
                !live.can(capability) ||
                live.can("clickhouseViews") ||
                !live.can(locks ? "locks" : "sessions")
              )
                return false
              const [listed, waits] = await Promise.all([
                live.can("sessions") ? readActivity(conn.id, signal) : undefined,
                locks ? readLocks(conn.id, signal) : undefined,
              ])
              return sameStop(session, action, listed, waits)
            },
          )
          if (!current) {
            refresh()
            throw new ChangedPerformanceTarget(changed)
          }
          if (cancel) await cancelStatement(conn.id, session.pid)
          else await endSession(conn.id, session.pid)
        },
        onDone: refresh,
      }
    })
  }

  return {
    can: allowed,
    cancel: (session: StopSubject) => stop(session, "cancel"),
    terminate: (session: StopSubject) => stop(session, "terminate"),
    dialog,
  }
}

export type Stops = ReturnType<typeof useStops>
