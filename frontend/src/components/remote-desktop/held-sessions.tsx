"use client"

import { usePathname, useRouter } from "next/navigation"
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react"
import { dockOffset, firstDock, useBottomStack, useStackOccupant } from "@/components/dock"
import Link from "@/components/link"
import { LoadingPanel } from "@/components/loading"
import { Page, PageContext } from "@/components/page"
import { Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { useLatePart } from "@/hooks/use-late-part"
import { holdTab } from "@/lib/routing/full-load"
import { REMOTE_DESKTOP_HREF, sessionHref, type RdOS, type SessionMode } from "@/lib/remote-desktop"

// The Guacamole client draws into the page's own DOM and reads the window's
// size and keyboard; there is nothing of it to render on the server.
const loadSession = () =>
  import("@/components/remote-desktop/session").then((session) => session.RemoteSession)

const loadDock = () =>
  import("@/components/remote-desktop/held-dock").then((dock) => dock.HeldSessionsDock)

/** What a held session says of itself, for the dock and the rail's link. */
export type HeldState = {
  name: string
  os: RdOS
  live: boolean
  /** How the screen is drawn, in the computer's words: Screen Sharing, Remote Desktop, Stream. */
  drawn: string
  /** The round trip, said, when it is known. */
  latency?: string
  /** The tailnet's path to the computer, direct or relayed, when it is known. */
  path?: string
}

/**
 * chosen is whether the mode came from the address or the reader; a session
 * opened without one takes the computer's own default once it is read.
 */
export type Held = { id: string; mode: SessionMode; chosen: boolean } & Partial<HeldState>

type HeldSessions = {
  held: Held[]
  /** The session shown last, which the rail's Remote Desktop goes back to. */
  latest?: Held
  /** Opens a computer's session, or shows the one already open; a mode of null keeps its own. */
  hold: (id: string, mode: SessionMode | null) => void
  describe: (id: string, state: HeldState) => void
  release: (id: string) => void
}

const HeldSessionsContext = createContext<HeldSessions | null>(null)

/**
 * The remote sessions open in this tab, kept for as long as the tab is.
 *
 * A session is a live connection: guacd's tunnel, or Sunshine's stream in its
 * frame. Drawn by the session page, it went with the page, so a look at
 * another page and back meant connecting again, and to a Mac signing in again.
 * The sessions are drawn here, in the shell, instead: the session page only
 * says which one it shows, and every other one stays connected, hidden, until
 * it is disconnected.
 */
export function HeldSessionsProvider({ children }: { children: React.ReactNode }) {
  const [held, setHeld] = useState<Held[]>([])
  // Kept apart from the order of `held`: moving a session in that list would
  // move its frame in the page, and a frame that moves loads again.
  const [latestId, setLatestId] = useState<string>()
  const hold = useCallback((id: string, mode: SessionMode | null) => {
    setLatestId(id)
    setHeld((sessions) => {
      const open = sessions.find((session) => session.id === id)
      if (!open) return [...sessions, { id, mode: mode ?? "control", chosen: mode !== null }]
      if (!mode || (open.mode === mode && open.chosen)) return sessions
      return sessions.map((session) =>
        session.id === id ? { ...session, mode, chosen: true } : session,
      )
    })
  }, [])
  const describe = useCallback((id: string, state: HeldState) => {
    setHeld((sessions) =>
      sessions.some(
        (session) =>
          session.id === id &&
          (Object.keys(state) as (keyof HeldState)[]).some((key) => session[key] !== state[key]),
      )
        ? sessions.map((session) => (session.id === id ? { ...session, ...state } : session))
        : sessions,
    )
  }, [])
  const release = useCallback((id: string) => {
    setHeld((sessions) => sessions.filter((session) => session.id !== id))
  }, [])
  const live = held.some((session) => session.live)
  useEffect(() => (live ? holdTab(() => true) : undefined), [live])
  const latest = held.find((session) => session.id === latestId) ?? held.at(-1)
  const value = useMemo(
    () => ({ held, latest, hold, describe, release }),
    [held, latest, hold, describe, release],
  )
  return <HeldSessionsContext.Provider value={value}>{children}</HeldSessionsContext.Provider>
}

export function useHeldSessions() {
  const value = useContext(HeldSessionsContext)
  if (!value) throw new Error("useHeldSessions needs HeldSessionsProvider")
  return value
}

/** Where a held session is shown, in the mode it is in. */
export function heldHref(session: Pick<Held, "id" | "mode">) {
  return `${sessionHref(session.id)}?mode=${session.mode}`
}

/**
 * Every held session, drawn after the page: the one the address names takes
 * the page's place, the rest stay mounted and hidden, connected. A hidden
 * frame keeps its document, so a stream keeps playing and a tunnel keeps its
 * screen; nothing is torn down until Disconnect.
 */
export function HeldSessionsHost() {
  const { held, hold, describe, release } = useHeldSessions()
  const pathname = usePathname()
  const router = useRouter()
  const shown = held.find((session) => pathname === sessionHref(session.id))
  // The dock's code comes with the first session, while that is still on
  // screen, and the dock then stays: it sinks away when the last one ends.
  const [used, setUsed] = useState(false)
  if (held.length > 0 && !used) setUsed(true)
  const session = useLatePart(loadSession, used)
  const RemoteSession = session.part
  const dock = useLatePart(loadDock, used)
  const HeldSessionsDock = dock.part
  const behind = !shown && held.length > 0
  // Without its code a session was never connected. One the reader has left is let go, so that no
  // panel speaks of it and it does not connect behind another page once the code can be had.
  useEffect(() => {
    if (!session.failed) return
    for (const { id } of held) if (id !== shown?.id) release(id)
  }, [session.failed, held, shown?.id, release])
  return (
    <>
      {held.map((open) => {
        const visible = open === shown
        return (
          <div
            key={open.id}
            data-slot="held-session"
            data-computer={open.id}
            hidden={!visible}
            className="h-full"
          >
            {RemoteSession ? (
              <RemoteSession
                id={open.id}
                mode={open.mode}
                modeChosen={open.chosen}
                visible={visible}
                onMode={(next) => {
                  hold(open.id, next)
                  router.replace(`${sessionHref(open.id)}?mode=${next}`, { scroll: false })
                }}
                onDisconnect={() => release(open.id)}
                onState={(state) => describe(open.id, state)}
              />
            ) : session.failed ? (
              <SessionWithoutCode onRetry={session.again} />
            ) : (
              <LoadingPanel />
            )}
          </div>
        )
      })}
      {HeldSessionsDock ? (
        <HeldSessionsDock open={behind} held={held} onRelease={release} />
      ) : (
        behind &&
        dock.failed &&
        RemoteSession && <HeldWithoutDock held={held} onRetry={dock.again} />
      )}
    </>
  )
}

/**
 * The session's page while its code cannot be had: nothing is connected yet, and nothing is lost.
 * The rail's Remote Desktop leads back into a session that is open, so the way out is said here.
 */
function SessionWithoutCode({ onRetry }: { onRetry: () => void }) {
  return (
    <Page rise>
      <PageContext title="Remote Desktop" />
      <Notice
        live="alert"
        tone="danger"
        title="The remote session could not be loaded"
        action={
          <span className="flex flex-wrap gap-2">
            <Button type="button" size="xs" variant="outline" onClick={onRetry}>
              Try again
            </Button>
            <Button asChild size="xs" variant="outline">
              <Link href={REMOTE_DESKTOP_HREF}>Back to the computers</Link>
            </Button>
          </span>
        }
      />
    </Page>
  )
}

/**
 * The way back to the sessions while the dock's code cannot be had: they are still connected, and
 * one of them may be playing. It is written with what the shell already holds.
 */
function HeldWithoutDock({ held, onRetry }: { held: Held[]; onRetry: () => void }) {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const { docks, occupied } = useBottomStack()
  const id = useStackOccupant(element, "dock")
  return (
    <aside
      ref={setElement}
      aria-label="Remote sessions"
      data-slot="held-sessions-missing"
      style={{ bottom: dockOffset(docks[id] ?? firstDock(occupied), occupied) }}
      className="fixed right-[max(min(1.25rem,20px),var(--safe-right))] z-float flex w-inspector max-w-[calc(100vw-max(min(1.25rem,20px),var(--safe-left))-max(min(1.25rem,20px),var(--safe-right)))] flex-col gap-2 glass-menu p-3"
    >
      <p role="status" className="text-body">
        {held.length === 1 ? "A remote session is" : `${held.length} remote sessions are`} still
        connected. The panel for {held.length === 1 ? "it" : "them"} could not be loaded.
      </p>
      <div className="flex flex-wrap gap-2">
        {held.map((session) => (
          <Button key={session.id} asChild size="xs" variant="outline">
            <Link href={heldHref(session)}>Open {session.name ?? "the session"}</Link>
          </Button>
        ))}
        <Button type="button" size="xs" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      </div>
    </aside>
  )
}
