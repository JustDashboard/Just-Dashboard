"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { answers } from "@/lib/answers"
import { ApiError, del, get, post, put } from "@/lib/api"
import { nextStep } from "@/lib/shared-reads"
import type { AppDomainStatus } from "@/lib/types"
import { useAdopted } from "@/hooks/use-adopted"
import { usePoll } from "@/hooks/use-poll"

/**
 * This server's just-dashboard.com address (`/dashboard/link/domain`).
 *
 * Opening the page is what asks the site again (the backend reads `GET /domain` on each read),
 * so the steady cadence is slow; while something is under way — the wildcard being issued, or
 * an offered address being claimed by itself — the page asks every three seconds until it settles.
 * Each mutation's answer is drawn at once, as the link's own hook does.
 *
 * A route that answers 404 is a backend without the feature: the hook reports `missing` and the
 * pages leave the offer out rather than show an error for something that is not there.
 */

const SETTLING_POLL = 3000
const STEADY_POLL = 60_000

/** Whether the server is in the middle of something the page should watch closely. */
function settling(status: AppDomainStatus) {
  const claiming = Boolean(status.offer && !status.offer.error && !status.domain)
  return claiming || status.certificate?.state === "issuing"
}

const address = "/dashboard/link/domain"
const read = (signal?: AbortSignal) => get<AppDomainStatus>(address, undefined, signal)

export function useAppDomain({
  enabled = true,
  editor = false,
}: { enabled?: boolean; editor?: boolean } = {}) {
  const [settle, setSettle] = useState(false)
  // Deployments share a reading. Connect edits it, so it opens on a fresh answer and
  // keeps its own poll. Dropping the shared answer as a claim leaves would unmount
  // the form that must keep the typed handle and show any refusal.
  const poll = usePoll(read, settle ? SETTLING_POLL : STEADY_POLL, [], {
    enabled,
    key: editor ? undefined : address,
    remember: !editor,
  })

  const [status, adopt] = useAdopted(poll)
  // Connect must still hear when a deployment starts using this address. An
  // answer already in flight at that point cannot settle the Unlink question.
  const [check, setCheck] = useState(0)
  const { refresh: ask } = poll
  const refresh = useCallback(() => {
    if (editor) setCheck(nextStep())
    ask()
  }, [editor, ask])
  useEffect(() => {
    if (!editor || !enabled) return
    const unsubscribe = answers.onDropped((reached, _, reason) => {
      if (reason === "change" && reached(address)) refresh()
    })
    return () => {
      unsubscribe()
    }
  }, [editor, enabled, refresh])
  const checking = editor && (poll.loading || (poll.asked ?? 0) < check)
  // The pace is the one of the status on screen, which the last answer to land may not be.
  const settles = status !== undefined && settling(status)
  if (settles !== settle) setSettle(settles)

  /** A refusal that says the page is out of date is followed by a read, so both are true together. */
  const guarded = useCallback(
    async <T>(run: () => Promise<T>) => {
      try {
        return await run()
      } catch (err) {
        if (err instanceof ApiError && (err.status === 409 || err.status === 403)) {
          try {
            adopt(await read())
          } catch {
            // The refusal is what the person needs to hear; a failed re-read says nothing more.
          }
        }
        throw err
      }
    },
    [adopt],
  )

  const claim = useCallback(
    (handle: string) =>
      guarded(async () => adopt(await put<AppDomainStatus>("/dashboard/link/domain", { handle }))),
    [adopt, guarded],
  )

  const release = useCallback(
    () =>
      guarded(async () => {
        await del("/dashboard/link/domain")
        adopt(await read())
      }),
    [adopt, guarded],
  )

  const issue = useCallback(
    () =>
      guarded(async () => adopt(await post<AppDomainStatus>("/dashboard/link/domain/certificate"))),
    [adopt, guarded],
  )

  const setAutoAssign = useCallback(
    (autoAssign: boolean) =>
      guarded(async () =>
        adopt(await put<AppDomainStatus>("/dashboard/link/domain/settings", { autoAssign })),
      ),
    [adopt, guarded],
  )

  const missing = poll.error instanceof ApiError && poll.error.status === 404

  return useMemo(
    () => ({
      status: missing ? undefined : status,
      missing,
      error: missing ? undefined : poll.error,
      loading: poll.loading,
      refresh,
      checking,
      claim,
      release,
      issue,
      setAutoAssign,
    }),
    [
      missing,
      status,
      poll.error,
      poll.loading,
      refresh,
      checking,
      claim,
      release,
      issue,
      setAutoAssign,
    ],
  )
}

export type AppDomainControls = ReturnType<typeof useAppDomain>
