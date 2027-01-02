"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { answers } from "@/lib/answers"
import { ApiError, get, post } from "@/lib/api"
import { earlySession, untilAnswered } from "@/lib/session-probe"
import { forgetWorkingState } from "@/lib/view-state"
import { signInWithPasskey } from "@/lib/passkeys"
import type { AuthStatus, Capability } from "@/lib/types"

type AuthContextValue = {
  status: AuthStatus | null
  loading: boolean
  /**
   * Why the first probe has no answer yet, while it is still asking: the
   * failure being waited out. `loading` stays true beside it, so the shell
   * keeps its splash and says this rather than sending anyone to sign in.
   */
  stalled: unknown
  sessionEnded: boolean
  refresh: () => Promise<AuthStatus | null>
  login: (username: string, password: string) => Promise<AuthStatus>
  /** A passkey in place of the password; an enrolled account still owes its code. */
  loginWithPasskey: (options: {
    conditional?: boolean
    signal?: AbortSignal
  }) => Promise<AuthStatus>
  verifyTotp: (code: string) => Promise<AuthStatus>
  logout: () => Promise<void>
  can: (capability: Capability) => boolean
}

const AuthContext = createContext<AuthContextValue | null>(null)
const ReadSession = createContext<AbortSignal | null>(null)

/** The session this tree was shown to, including while its replacement is being checked. */
export const useReadSession = () => useContext(ReadSession) ?? answers.session()

/** Whose answers a session's reads are: who is signed in, how far, and what they may do. */
export function whoseAnswers(status: AuthStatus | null): string {
  const may: unknown = status?.capabilities
  return JSON.stringify([
    status?.user?.id,
    status?.user?.role,
    status?.authenticated,
    // An answer that is not a list is for whatever draws it to stumble over, not for this.
    Array.isArray(may) ? may.toSorted() : may,
  ])
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [stalled, setStalled] = useState<unknown>()
  const [sessionEnded, setSessionEnded] = useState(false)
  const [readSession, setReadSession] = useState(answers.session)
  const [workspace, setWorkspace] = useState(0)
  const recovering = useRef<number | undefined>(undefined)
  const generation = useRef(0)
  const currentStatus = useRef<AuthStatus | null>(null)
  const logoutPending = useRef<Promise<void> | null>(null)
  const workingOwner = useRef<number | null>(null)
  const drawnFor = useRef<string | undefined>(undefined)
  const router = useRouter()

  const applyStatus = useCallback((next: AuthStatus | null, signingIn = false) => {
    let anotherOwner = false
    if (next?.user?.id !== undefined) {
      let owner = workingOwner.current
      try {
        const stored = sessionStorage.getItem("jd.working.owner")
        if (owner === null && stored !== null && /^\d+$/.test(stored)) owner = Number(stored)
      } catch {
        // Storage can be unavailable; the in-memory owner still fences SPA sign-ins.
      }
      anotherOwner = owner !== null && owner !== next.user.id
      if (anotherOwner || (owner === null && signingIn)) forgetWorkingState()
      workingOwner.current = next.user.id
      try {
        sessionStorage.setItem("jd.working.owner", String(next.user.id))
      } catch {
        // Reauthentication within this document still has the owner above.
      }
    }
    // What the tab remembers was given to one account with what it may do. Another
    // account, a permission added or taken away, a session that ended or that owes a
    // code: none of them is drawn anything from before.
    const reader = whoseAnswers(next)
    const changed = drawnFor.current !== undefined && drawnFor.current !== reader
    if (changed || signingIn) answers.forget()
    else if (anotherOwner) answers.forget({ announce: false })
    // The account ID alone does not distinguish an administrator's editor from the same
    // account after a downgrade. A recheck with unchanged permissions preserves that editor.
    if (currentStatus.current?.authenticated && next?.authenticated && changed)
      setWorkspace((previous) => previous + 1)
    drawnFor.current = reader
    currentStatus.current = next
    setReadSession(answers.session())
    setStatus(next)
  }, [])

  const refresh = useCallback(async () => {
    const requested = generation.current
    // Two rechecks can overlap. Once one confirms a new role or account, the other's answer
    // belongs to the previous session even when neither involved an explicit sign-in.
    const session = answers.session()
    try {
      const next = await get<AuthStatus>("/auth/session", undefined, session)
      if (requested !== generation.current || session.aborted) return currentStatus.current
      applyStatus(next)
      return next
    } catch (err) {
      if (requested !== generation.current || session.aborted) return currentStatus.current
      // A 401 here is the normal "not signed in" answer, not a failure.
      if (err instanceof ApiError && err.isAuthProblem) {
        applyStatus(null)
        return null
      }
      throw err
    } finally {
      if (requested === generation.current) setLoading(false)
    }
  }, [applyStatus])

  useEffect(() => {
    const recover = () => {
      if (
        !currentStatus.current?.authenticated ||
        recovering.current === generation.current ||
        logoutPending.current
      )
        return
      const requested = generation.current
      recovering.current = requested
      // A late request can fail after another sign-in completed. Recheck once
      // before replacing that new session; ordinary transport failures never
      // emit this event.
      void refresh()
        .then((next) => {
          if (requested !== generation.current) return
          if (!next?.authenticated) {
            setSessionEnded(true)
            router.replace("/login?reason=session")
          }
        })
        .catch(() => {
          // A failed recheck is not evidence that a newer sign-in ended.
          // Keep the current identity and allow the next request to retry.
        })
        .finally(() => {
          if (recovering.current === requested) recovering.current = undefined
        })
    }
    window.addEventListener("jd:authentication-lost", recover)
    return () => window.removeEventListener("jd:authentication-lost", recover)
  }, [status?.authenticated, refresh, router])

  useEffect(() => {
    const requirePasswordChange = () => {
      generation.current++
      const current = currentStatus.current
      applyStatus(
        current ? { ...current, authenticated: false, needsPasswordChange: true } : current,
      )
      setLoading(false)
      setStalled(undefined)
      router.replace("/login")
    }
    window.addEventListener("jd:password-change-required", requirePasswordChange)
    return () => window.removeEventListener("jd:password-change-required", requirePasswordChange)
  }, [applyStatus, router])

  useEffect(() => {
    // Establishing who the caller is on mount: the canonical case for an
    // effect, since it subscribes this app to state the server owns.
    //
    // Only the server saying so makes this browser signed out. A 429, a 502
    // during a restart or a network that is not back yet used to count as
    // that too, and sent a signed-in person to the sign-in form with the
    // page they asked for lost; those are waited out and asked again
    // (`lib/session-probe.ts`), with `loading` still true.
    let cancelled = false
    const probe = (initial: boolean) => {
      const requested = generation.current
      const live = () => !cancelled && requested === generation.current
      const ask = (attempt: number) =>
        (initial && attempt === 1 ? earlySession(live) : undefined) ??
        get<AuthStatus>("/auth/session", undefined, answers.session())
      void untilAnswered(ask, {
        signedOut: (err) => err instanceof ApiError && err.isAuthProblem,
        live,
        onWait: (err) => {
          console.error("session probe failed, asking again", err)
          setStalled(err)
        },
      })
        .then((next) => {
          if (!live() || next === undefined) return
          // Keep the shell's sign-out redirect until the answer is known. A replacement
          // account must start with a clean workspace even when the probe answered at once.
          if (!initial && next?.authenticated) setWorkspace((previous) => previous + 1)
          applyStatus(next)
        })
        .catch(() => {
          if (live()) applyStatus(null)
        })
        .finally(() => {
          if (!live()) return
          setStalled(undefined)
          setLoading(false)
        })
    }
    const unsubscribe = answers.onDropped((_, origin) => {
      if (!origin || logoutPending.current) return
      if (origin === "here") {
        setReadSession(answers.session())
        return
      }
      // Another tab (including the Hub ticket page) replaced our cookie. Nothing from the
      // previous session may stay on screen while the server tells us which account it is.
      // Forgetting who we drew for also keeps the answer from being broadcast back.
      generation.current++
      drawnFor.current = undefined
      currentStatus.current = null
      setStatus(null)
      setLoading(true)
      setSessionEnded(false)
      setStalled(undefined)
      probe(false)
    })
    probe(true)
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [applyStatus])

  const login = useCallback(
    async (username: string, password: string) => {
      // The logout response expires the cookie. Finish it before accepting a
      // newer login cookie, including when Sign out was pressed more than once.
      await logoutPending.current?.catch(() => undefined)
      const requested = ++generation.current
      const next = await post<AuthStatus>("/auth/login", { username, password })
      if (requested !== generation.current) return next
      setSessionEnded(false)
      applyStatus(next, true)
      return next
    },
    [applyStatus],
  )

  const loginWithPasskey = useCallback(
    async (options: { conditional?: boolean; signal?: AbortSignal }) => {
      await logoutPending.current?.catch(() => undefined)
      const requested = ++generation.current
      const next = await signInWithPasskey(options)
      if (requested !== generation.current) return next
      setSessionEnded(false)
      applyStatus(next, true)
      return next
    },
    [applyStatus],
  )

  const verifyTotp = useCallback(
    async (code: string) => {
      await logoutPending.current?.catch(() => undefined)
      const requested = ++generation.current
      const next = await post<AuthStatus>("/auth/2fa/verify", { code })
      if (requested === generation.current) applyStatus(next)
      return next
    },
    [applyStatus],
  )

  const logout = useCallback(async () => {
    if (logoutPending.current) return logoutPending.current
    const requested = ++generation.current
    forgetWorkingState()
    const pending = (async () => {
      try {
        await post("/auth/logout")
      } finally {
        if (requested === generation.current) {
          generation.current++
          applyStatus(null)
          router.push("/login")
        }
      }
    })()
    logoutPending.current = pending
    // Stop reading now. Other tabs must recheck after the server expires the cookie, once.
    answers.forget({ announce: false })
    try {
      await pending
    } finally {
      if (logoutPending.current === pending) logoutPending.current = null
    }
  }, [applyStatus, router])

  const can = useCallback(
    (capability: Capability) => status?.capabilities?.includes(capability) ?? false,
    [status],
  )

  const value = useMemo(
    () => ({
      status,
      loading,
      stalled,
      sessionEnded,
      refresh,
      login,
      loginWithPasskey,
      verifyTotp,
      logout,
      can,
    }),
    [
      status,
      loading,
      stalled,
      sessionEnded,
      refresh,
      login,
      loginWithPasskey,
      verifyTotp,
      logout,
      can,
    ],
  )

  return (
    <AuthContext.Provider value={value}>
      <ReadSession.Provider key={workspace} value={readSession}>
        {children}
      </ReadSession.Provider>
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider")
  return ctx
}
