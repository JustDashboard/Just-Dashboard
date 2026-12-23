"use client"

import { createContext, useCallback, useContext, useMemo, useState } from "react"
import { ApiError, del, get, post, put } from "@/lib/api"
import { firstReportDue, shellHub, type ShellHub } from "@/lib/hub-link"
import type { HubLinkCheck, HubLinkScope, HubLinkStatus } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"

/**
 * This server's link to a Just Hub, in the two shapes its readers need.
 *
 * The shell's: `HubLinkProvider` reads `GET /dashboard/hub` for the server switcher, the palette's
 * Servers and the rail's notice card — and only while the session says a hub link is stored
 * (`auth.hub?.linked`, hub-link-protocol §8.3); the tab names the server once there is one. An
 * unlinked server makes no request at all, so its shell is the shell it was. Every reader asks
 * `useShellHub()`, which is `null` until there is something to draw.
 *
 * The Settings page's: `useHubLink()`, the account link's hook (`use-account-link.ts`) pointed at
 * the hub's routes — it reads whatever the state, asks every few seconds while a request waits so
 * approving in the hub flips the page to linked, and draws each mutation's answer at once.
 */

/** The fleet's states move on the hub's heartbeat: fifteen seconds, unless the hub sets another. */
const SHELL_POLL = 15_000
/**
 * Until the first report, the hub has listed nothing yet and the report is seconds away, so the
 * shell and the page read again at the waiting request's pace rather than a heartbeat later.
 */
const FIRST_REPORT_POLL = 3000

export type ShellHubValue = ShellHub & {
  /** `/dashboard/hub` has answered; before it, an empty fleet means "not read yet". */
  answered: boolean
  refresh: () => void
}

const ShellHubContext = createContext<ShellHubValue | null>(null)

export function HubLinkProvider({ children }: { children: React.ReactNode }) {
  const { status: auth } = useAuth()
  const session = auth?.authenticated ? auth.hub : undefined
  const linked = Boolean(session?.linked)
  const [due, setDue] = useState(false)
  const { data, error, refresh } = usePoll(
    async (signal) => {
      const next = await get<HubLinkStatus>("/dashboard/hub", undefined, signal)
      setDue(firstReportDue(next))
      return next
    },
    due ? FIRST_REPORT_POLL : SHELL_POLL,
    [],
    { enabled: linked },
  )
  const answered = linked && data !== undefined

  const value = useMemo<ShellHubValue | null>(() => {
    const hub = shellHub(session, answered ? data : undefined, Boolean(error))
    return hub ? { ...hub, answered, refresh } : null
  }, [session, answered, data, error, refresh])

  return <ShellHubContext.Provider value={value}>{children}</ShellHubContext.Provider>
}

/** The hub the shell draws, or `null`: with no hub link nothing hub-shaped renders. */
export function useShellHub() {
  return useContext(ShellHubContext)
}

/**
 * A refusal that says the page is out of date — the terminal connected first (`409
 * already_linked`), a request is already waiting (`link_pending`), the link was switched off
 * (`hub_link_disabled`). Such a refusal is followed by a read, which redraws the page into what is
 * true, and whatever form was pressed goes with it, so what it said must outlive the form.
 */
export function outdated(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 409 || err.code === "hub_link_disabled")
}

/**
 * A request waits on a person in the hub; three seconds is how long the page lags their click. A
 * link just made reads at the same pace until its first report has gone (`firstReportDue`), so the
 * page says the report went a moment after it did, not a heartbeat later.
 */
const PENDING_POLL = 3000
const STEADY_POLL = 15_000

export function useHubLink() {
  const [state, setState] = useState<HubLinkStatus["state"]>()
  const [due, setDue] = useState(false)
  // The answer to the last mutation, until a read newer than it replaces it.
  const [adopted, setAdopted] = useState<{ status: HubLinkStatus; at: number }>()

  const read = useCallback(async (signal?: AbortSignal) => {
    const next = await get<HubLinkStatus>("/dashboard/hub", undefined, signal)
    setState(next.state)
    setDue(firstReportDue(next))
    return next
  }, [])

  const poll = usePoll(read, state === "pending" || due ? PENDING_POLL : STEADY_POLL)

  const adopt = useCallback((status: HubLinkStatus) => {
    setState(status.state)
    setDue(firstReportDue(status))
    setAdopted({ status, at: Date.now() })
  }, [])

  /** An `outdated` refusal is followed by a read: the page shows what is true, then the error. */
  const guarded = useCallback(
    async <T,>(run: () => Promise<T>) => {
      try {
        return await run()
      } catch (err) {
        if (outdated(err)) adopt(await read())
        throw err
      }
    },
    [adopt, read],
  )

  const begin = useCallback(
    (url: string, scope: HubLinkScope) =>
      guarded(async () => adopt(await post<HubLinkStatus>("/dashboard/hub", { url, scope }))),
    [adopt, guarded],
  )

  const cancel = useCallback(
    () =>
      guarded(async () => {
        await del("/dashboard/hub/request")
        adopt(await read())
      }),
    [adopt, guarded, read],
  )

  const changeScope = useCallback(
    (scope: HubLinkScope) =>
      guarded(async () => adopt(await put<HubLinkStatus>("/dashboard/hub/scope", { scope }))),
    [adopt, guarded],
  )

  /** The status after a heartbeat attempt, so the caller can say whether it got through. */
  const sync = useCallback(
    () =>
      guarded(async () => {
        const next = await post<HubLinkStatus>("/dashboard/hub/sync")
        adopt(next)
        return next
      }),
    [adopt, guarded],
  )

  /**
   * Whether the hub was told (§8.2): the link is cleared here either way, and a hub that could not
   * be reached still lists this server until it is removed there.
   */
  const disconnect = useCallback(
    () =>
      guarded(async () => {
        const answer = await del<{ hubNotified?: boolean } | undefined>("/dashboard/hub")
        adopt(await read())
        return answer?.hubNotified !== false
      }),
    [adopt, guarded, read],
  )

  /**
   * The URL rule without starting anything (§8.2): the address as Connect would store it, and
   * whose machine answers there. It contacts nothing but this server's own tailscaled.
   */
  const check = useCallback(
    (url: string, signal?: AbortSignal) =>
      get<HubLinkCheck>("/dashboard/hub/check", { url }, signal),
    [],
  )

  /**
   * "Let Just Hub sign me in" (hub-link-protocol §9.3). The password and code are this account's
   * own, asked again; the page reads the result back rather than guessing it.
   */
  const allowSignIn = useCallback(
    (hubUser: string, password: string, code: string) =>
      guarded(async () => {
        await put("/account/hub-signin", { hubUser, password, code })
        adopt(await read())
      }),
    [adopt, guarded, read],
  )

  const revokeSignIn = useCallback(
    () =>
      guarded(async () => {
        await del("/account/hub-signin")
        adopt(await read())
      }),
    [adopt, guarded, read],
  )

  /** An administrator removing someone's grant. */
  const removeGrant = useCallback(
    (userId: number) =>
      guarded(async () => {
        await del(`/dashboard/hub/signin/${userId}`)
        adopt(await read())
      }),
    [adopt, guarded, read],
  )

  /** One capability of protocol 2 on or off (§7.5); the answer is the status. */
  const setCapability = useCallback(
    (name: string, on: boolean) =>
      guarded(async () =>
        adopt(
          await put<HubLinkStatus>(`/dashboard/hub/capabilities/${encodeURIComponent(name)}`, {
            on,
          }),
        ),
      ),
    [adopt, guarded],
  )

  const status = adopted && (poll.lastSuccess ?? 0) < adopted.at ? adopted.status : poll.data

  return useMemo(
    () => ({
      status,
      error: poll.error,
      refresh: poll.refresh,
      begin,
      cancel,
      changeScope,
      sync,
      disconnect,
      check,
      allowSignIn,
      revokeSignIn,
      removeGrant,
      setCapability,
    }),
    [
      status,
      poll.error,
      poll.refresh,
      begin,
      cancel,
      changeScope,
      sync,
      disconnect,
      check,
      allowSignIn,
      revokeSignIn,
      removeGrant,
      setCapability,
    ],
  )
}
