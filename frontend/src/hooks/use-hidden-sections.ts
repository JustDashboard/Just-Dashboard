"use client"

import { useCallback, useMemo } from "react"
import { get, put } from "@/lib/api"
import { answers } from "@/lib/answers"
import { reapply } from "@/lib/current-row"
import { writes } from "@/lib/in-turn"
import type { AuthStatus } from "@/lib/types"
import { useAuth, useReadSession } from "@/hooks/use-auth"

/**
 * The sections the signed-in account keeps out of its sidebar, and the one
 * way to change them.
 *
 * Held on the account rather than in the browser: what somebody uses the
 * server for is true of them on every machine they sign in from, and the
 * session already carries it, so every reader of this is answered without a
 * request of its own. Saving reads the session back, which is what makes the
 * rail, the Overview and the palette follow at once.
 *
 * The server takes the whole list, and the one this tab has is from when the
 * session was last read. So `save` is given the list as it should look here and
 * sends what that changes, done to the list the account has now: a section
 * hidden on another machine since stays hidden.
 */
export function useHiddenSections() {
  const { status, refresh } = useAuth()
  const session = useReadSession()
  const account = status?.user?.id
  const list = status?.user?.hiddenSections
  const hidden: ReadonlySet<string> = useMemo(() => new Set(list), [list])

  const save = useCallback(
    async (sections: readonly string[]) => {
      const now = await writes.inTurn(
        ["/account/workspace"],
        async (signal) => {
          const current = await get<AuthStatus>("/auth/session", undefined, signal)
          if (!current.authenticated || !current.user || current.user.id !== account)
            throw new Error("The account changed. Open your workspace again.")
          return current.user.hiddenSections ?? []
        },
        { session, mark: answers.mark },
      )
      await put(
        "/account/workspace",
        { hiddenSections: reapply(list ?? [], sections, now) },
        { signal: session },
      )
      await refresh()
    },
    [account, list, refresh, session],
  )

  return { hidden, save }
}
