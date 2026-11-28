"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { get } from "@/lib/api"
import type { RequestEntry, RequestRows } from "@/lib/types"
import { olderThan } from "@/components/deploy/request-record-model"

/** One page, the window's own size. */
const PAGE = 500
/** The most rows the pane holds; past it the export is the way to the rest. */
export const ROWS_HELD = 20_000

type Older = {
  /** The question these rows answer; another one starts again. */
  key: string
  /** The window's rows as they were when the first older page was asked. */
  anchor: RequestEntry[]
  rows: RequestEntry[]
  more: boolean
  since?: string
  loading: boolean
  error?: Error
}

/**
 * Reading on past the window's newest rows.
 *
 * The window is read again every few seconds and its newest 500 slide on, so
 * a page joined to whatever the window last said would leave a gap between
 * them. The first older page therefore holds the rows on screen as they are,
 * and adds to their end; the reader goes back to the newest with one press.
 */
export function useOlderRequests({
  base,
  scope,
  question,
  asked,
  windowRows,
  total,
}: {
  base: string
  scope?: Record<string, number>
  /** What identifies the rows: the record, the filter and the window. */
  question: string
  /** The parameters the window's rows were asked with. */
  asked?: Record<string, unknown> & { since?: string }
  windowRows?: RequestEntry[]
  /** How many requests the window holds. */
  total: number
}) {
  const [state, setState] = useState<Older>()
  if (state && state.key !== question) setState(undefined)
  const held = state?.key === question ? state : undefined
  const request = useRef<AbortController>(undefined)
  useEffect(() => () => request.current?.abort(), [question])

  const rows = held ? held.anchor : (windowRows ?? [])
  const older = held?.rows
  const shown = (older?.length ?? 0) + rows.length
  const more = held ? held.more : total > rows.length

  const load = useCallback(() => {
    if (!asked || !windowRows || held?.loading) return
    const anchor = held?.anchor ?? windowRows
    const before = olderThan([...anchor, ...(held?.rows ?? [])])
    if (!before) return
    const since = held ? held.since : asked.since
    setState({
      key: question,
      anchor,
      rows: held?.rows ?? [],
      more: true,
      since,
      loading: true,
    })
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    get<RequestRows>(
      `${base}/requests/rows`,
      { ...asked, ...scope, since, until: undefined, ...before, limit: PAGE },
      controller.signal,
    ).then(
      (page) =>
        setState((current) =>
          current?.key === question
            ? {
                ...current,
                rows: [...current.rows, ...page.entries],
                // A page that adds nothing would be asked for for ever.
                more: page.more && page.entries.length > 0,
                loading: false,
              }
            : current,
        ),
      (error: unknown) => {
        if (controller.signal.aborted) return
        setState((current) =>
          current?.key === question
            ? {
                ...current,
                loading: false,
                error: error instanceof Error ? error : new Error(String(error)),
              }
            : current,
        )
      },
    )
  }, [asked, windowRows, held, question, base, scope])

  const reset = useCallback(() => {
    request.current?.abort()
    setState(undefined)
  }, [])

  return {
    /** The window's rows, held still while older ones are being read. */
    windowRows: held?.anchor,
    rows: older,
    reading: Boolean(held),
    more: more && shown < ROWS_HELD,
    capped: more && shown >= ROWS_HELD,
    loading: Boolean(held?.loading),
    error: held?.error,
    load,
    reset,
  }
}
