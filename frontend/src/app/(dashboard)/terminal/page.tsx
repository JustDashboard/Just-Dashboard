"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import {
  Plus,
  Cross,
  External,
  FolderOpen,
  Fullscreen,
  FullscreenClose,
  Layers,
  ShieldOff,
  SidebarLeftClose,
  SidebarLeftOpen,
  SidebarRightClose,
  SidebarRightOpen,
  TerminalWindow,
} from "@/components/icons"
import { notify } from "@/lib/toast"
import { del, get, patch, post } from "@/lib/api"
import type {
  TerminalActivity,
  TerminalList,
  TerminalWindow as Window,
  TerminalWorkspace,
} from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import {
  actionFor,
  formatChord,
  keymap,
  useKeymap,
  type ShortcutAction,
} from "@/lib/terminal/keymap"
import { usePanelSize } from "@/lib/panel-size"
import { useWorkbenchSize } from "@/hooks/use-workbench-size"
import { useAuth } from "@/hooks/use-auth"
import { breakpointQuery, useMediaQuery } from "@/lib/breakpoints"
import { SESSIONS, TOOLS, terminalColumns } from "@/lib/workspace-columns"
import { cn } from "@/lib/utils"
import { useViewState } from "@/lib/view-state"
import { IconAction } from "@/components/icon-action"
import { Page, WORKBENCH_WAITING } from "@/components/page"
import { Pane, PaneHeader } from "@/components/panel"
import { XtermPane, type XtermActions } from "@/components/xterm-pane"
import { TerminalActionsMenu } from "@/components/terminal/actions-menu"
import { SplitDivider } from "@/components/terminal/split-divider"
import { SplitDropOverlay } from "@/components/terminal/split-drop-overlay"
import { ProgramMark, ActivityMark } from "@/components/terminal/activity-mark"
import { ProductGlyph } from "@/components/product-logo"
import { windowLabel, windowProgram, windowActivity } from "@/lib/terminal/activity"
import {
  canSplit,
  detachWindow,
  dockLayout,
  dropDirection,
  layoutGeometry,
  layoutTab,
  leaves,
  neighbour,
  reconcileLayouts,
  resizeLayout,
  splitLayout,
  TERMINAL_WINDOW_DRAG,
  type Rect,
  type TerminalLayout,
  type SplitDirection,
} from "@/lib/terminal/layout"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { SessionRail } from "@/components/terminal/session-rail"
import { TerminalFrame } from "@/components/terminal/terminal-frame"
import { WindowStrip } from "@/components/terminal/window-strip"
import { WorkspaceTools, type ToolsTab } from "@/components/terminal/workspace-tools"
import { SourceBranch } from "@/components/git/glyphs"
import { MissingOrError, MissingScreen } from "@/components/missing-thing"
import { moduleOff } from "@/components/missing-thing-model"
import { PaneBar, type PaneStop } from "@/components/phone-panes"
import { ResizeHandle } from "@/components/resize-handle"
import { EmptyState, Notice } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { SplitGlyph } from "@/components/terminal/split-glyph"

const AGENTS = {
  codex: { name: "Codex", command: "codex --yolo", logo: "openai" },
  claude: { name: "Claude", command: "claude --dangerously-skip-permissions", logo: "claude" },
} as const

const AGENT_IDS = Object.keys(AGENTS) as (keyof typeof AGENTS)[]

/** What a phone shows one of: the bar's stops. The last two are the tools column's two halves. */
type PhonePane = "sessions" | "terminal" | ToolsTab

function paneStops(changed: number): PaneStop<PhonePane>[] {
  return [
    { key: "sessions", label: "Sessions", icon: <Layers /> },
    { key: "terminal", label: "Terminal", icon: <TerminalWindow /> },
    { key: "files", label: "Files", icon: <FolderOpen /> },
    {
      key: "git",
      label: "Git",
      icon: <SourceBranch />,
      count: changed,
      countClassName: "bg-git-modified",
    },
  ]
}

const TERMINAL_COLUMN = "@container/terminal flex min-h-0 min-w-0 flex-1 flex-col"

export default function TerminalPage() {
  const router = useRouter()
  const { can } = useAuth()
  // Which session, and within each session which window, was on screen. Kept
  // in the browser rather than in component state, so leaving for another
  // page and coming back lands where you were instead of on the first
  // session's first window. `view-state` draws its line at "how the page is
  // arranged" and a selection is normally on the other side of it; a terminal
  // is the exception, because here the selection *is* the arrangement — it is
  // the tab you had open, and a tab bar that forgot it would be broken.
  const [remembered, setRemembered] = useViewState<string>("terminal.session", "")
  const [rememberedWindows, setRememberedWindows] = useViewState<Record<string, string>>(
    "terminal.windows",
    {},
  )
  // What each visited window's socket last said it was doing — newer than any
  // poll, and dropped when the socket closes so the polled fields take over.
  const [activity, setActivity] = useState<Record<string, TerminalActivity>>({})
  // Windows whose socket in this browser has dropped, until it is back. The
  // listing cannot say so — to the server the PTY is alive and well — and the
  // server sends a window's state the moment a socket attaches, so the first
  // activity from a reattached socket is what clears it.
  const [dropped, setDropped] = useState<Record<string, boolean>>({})
  const windowRevisionRef = useRef<Record<string, number>>({})
  const [windowLists, setWindowLists] = useState<Record<string, Window[]>>({})
  const [visitedWindows, setVisitedWindows] = useState<{ id: string; sessionId: string }[]>([])
  const [storedLayouts, setLayouts] = useViewState<Record<string, TerminalLayout[]>>(
    "terminal.layouts",
    {},
  )
  const layouts = storedLayouts ?? {}
  const draftLayoutsRef = useRef<Record<string, TerminalLayout[]>>({})
  const [draftLayouts, setDraftLayouts] = useState<Record<string, TerminalLayout[]>>({})
  const [creating, setCreating] = useState(false)
  const [draggedWindow, setDraggedWindow] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{
    window: string
    direction: SplitDirection
    blocked: boolean
  } | null>(null)
  const creatingRef = useRef(false)
  const gridRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<XtermActions | null>(null)
  const [gridSize, setGridSize] = useState({ width: 0, height: 0 })
  const [wantRail, setShowRail] = useViewState("terminal.rail", true)
  const [wantTools, setShowTools] = useViewState("terminal.tools", true)
  const [railWidth, setRailWidth, resetRailWidth] = usePanelSize("terminal.rail", SESSIONS.base)
  const [toolsWidth, setToolsWidth, resetToolsWidth] = usePanelSize("terminal.tools", TOOLS.base)
  const { rowRef, width: rowWidth, element: workspaceRef, rem, ruler } = useWorkbenchSize()
  const [choice, setChoice] = useState<"sessions" | "tools" | "neither">()
  const columns = terminalColumns(rowWidth, railWidth, toolsWidth, wantRail, wantTools, choice, rem)
  const { pair, left, right } = columns
  // Beside a rail the touch toolbar wraps, costing the shell several rows.
  const landscape = useMediaQuery(
    `(pointer: coarse) and (orientation: landscape) and ${breakpointQuery("lg", "below")}`,
  )
  const phone = columns.single || landscape
  const showRail = !phone && columns.showRail
  const showTools = !phone && columns.showTools
  // One pane at a time, the session list and both tools are on the foot bar.
  const [pane, setPane] = useState<PhonePane>("terminal")
  // Which half of the tools column is open, kept across a navigation:
  // somebody working out of git is on that tab all afternoon. Held here
  // because a phone's bar picks it as well as the column's own strip.
  const [storedTab, setToolsTab] = useViewState<ToolsTab | "diff">("terminal.tools.tab", "files")
  // A browser that last had the Diff tab open comes back to the tab it grew into.
  const toolsTab: ToolsTab = storedTab === "diff" ? "git" : storedTab
  const [changed, setChanged] = useState(0)
  // Avoid opening the tree and polling git until requested. Keep a tool's
  // draft mounted if the window shrinks while it is open.
  const [toolsSeen, setToolsSeen] = useState(false)
  if (showTools && !toolsSeen) setToolsSeen(true)
  // The emulator is put away, not covered, while another pane is up, so
  // nothing in it takes the keyboard or is read out from behind the pane that
  // is shown. Out of sight it has no box to fit, so it is told it is not
  // visible (`XtermPane`'s `visible`): it keeps its grid and its socket, and
  // is fitted and says its size again when it is shown. Covered, it also
  // followed the window while nobody could see it: where a phone's keyboard
  // shrinks the window, typing in the session filter fitted the shell to a
  // few rows and told it so.
  const terminalShown = !phone || pane === "terminal"
  const focusOnShow = useRef(false)
  const [immersive, setImmersive] = useState(false)
  const [short, setShort] = useState(false)
  // A landscape keyboard can leave only enough room for a single toolbar.
  const compact = landscape && !columns.single && short && !immersive && terminalShown
  const paneBar = phone && !immersive && !compact
  const focusPaneRef = useRef<(() => void) | null>(null)
  const navigationRef = useRef<Partial<Record<ShortcutAction, () => void>>>({})
  const params = useSearchParams()
  const requestedCwd = params.get("cwd")
  // A shell as a chosen host account: System users' Open terminal links here.
  const requestedAccount = params.get("as")
  const requestedSession = params.get("session")
  const launched = useRef(false)
  // Five seconds rather than ten: the listing now carries whether each session
  // is working, and that is worth seeing sooner. The remembered windows of
  // sessions that no longer exist are dropped as each listing arrives, so the
  // store does not fill with the ids of shells that ended weeks ago.
  const { data, error, loading, refresh } = usePoll(async (signal) => {
    const list = await get<TerminalList>("/terminal/", undefined, signal)
    if (!signal.aborted) {
      const live = new Set(list.sessions.map((session) => session.id))
      if (Object.keys(layouts).some((id) => !live.has(id))) {
        setLayouts((groups) =>
          Object.fromEntries(Object.entries(groups).filter(([id]) => live.has(id))),
        )
      }
      if (Object.keys(rememberedWindows).some((id) => !live.has(id))) {
        setRememberedWindows((windows) =>
          Object.fromEntries(Object.entries(windows).filter(([id]) => live.has(id))),
        )
      }
    }
    return list
  }, 5000)

  const openSession = useCallback(
    async (cwd?: string, asUser?: string) => {
      try {
        // No title, even for a shell opened in a chosen directory: the rail
        // follows the shell, whose prompt names the directory it is in, and a
        // title given here would pin the row to the folder it started in.
        const session = await post<{ id: string; windowId: string }>("/terminal/", {
          rows: 30,
          cols: 110,
          cwd,
          asUser,
        })
        await refresh()
        setRemembered(session.id)
        setRememberedWindows((windows) => ({ ...windows, [session.id]: session.windowId }))
        // A session opened from a phone's list is opened to be typed into.
        setPane("terminal")
      } catch (err) {
        notify.error("Could not open a terminal", err)
      }
    },
    [refresh, setRemembered, setRememberedWindows],
  )

  useEffect(() => {
    if (!requestedCwd && !requestedAccount) {
      launched.current = false
      return
    }
    if (launched.current || !data) return
    launched.current = true
    const url = new URL(window.location.href)
    url.searchParams.delete("cwd")
    url.searchParams.delete("as")
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash)
    void openSession(requestedCwd ?? undefined, requestedAccount ?? undefined)
  }, [requestedCwd, requestedAccount, data, openSession])

  // A session named in the address — the Overview's shells link to one — is
  // picked as if from the rail, so it is also the one the next visit opens on.
  useEffect(() => {
    if (!requestedSession) return
    setRemembered(requestedSession)
    const url = new URL(window.location.href)
    url.searchParams.delete("session")
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash)
  }, [requestedSession, setRemembered])

  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement) setImmersive(false)
    }
    document.addEventListener("fullscreenchange", onChange)
    return () => document.removeEventListener("fullscreenchange", onChange)
  }, [])

  const sessions = data?.sessions ?? []
  const wanted = requestedSession ?? remembered
  const active = sessions.some((session) => session.id === wanted)
    ? wanted
    : (sessions[0]?.id ?? null)
  const activeSession = sessions.find((session) => session.id === active)
  const windows = usePoll<Window[]>(
    async (signal) => {
      const sessionId = active ?? ""
      const revision = windowRevisionRef.current[sessionId] ?? 0
      const list = await get<Window[]>(
        `/terminal/${encodeURIComponent(active ?? "")}/windows`,
        undefined,
        signal,
      )
      if (!signal.aborted && revision === (windowRevisionRef.current[sessionId] ?? 0)) {
        // A listing begun before creation/closure cannot overwrite the new
        // window set and unmount a terminal that is already running.
        // Keep each result with its session. usePoll retains its previous data
        // during a fetch, which otherwise shows the old session's windows.
        setWindowLists((previous) =>
          Object.fromEntries(
            sessions.map((session) => [
              session.id,
              session.id === active ? list : (previous[session.id] ?? []),
            ]),
          ),
        )
      }
      return list
    },
    5000,
    [active],
    { enabled: Boolean(active) },
  )
  const windowList = windowLists[active ?? ""] ?? []
  const activeWindow =
    windowList.find((window) => window.id === rememberedWindows[active ?? ""]) ?? windowList[0]

  // A PTY's bounded byte history cannot reconstruct a TUI screen. Keep every
  // visited emulator consuming its stream until its window or session closes.
  const openWindows = visitedWindows.filter(
    (window) =>
      sessions.some((session) => session.id === window.sessionId) &&
      windowLists[window.sessionId]?.some((item) => item.id === window.id),
  )
  if (active && activeWindow && !openWindows.some((window) => window.id === activeWindow.id)) {
    openWindows.push({ id: activeWindow.id, sessionId: active })
  }
  const groups = reconcileLayouts(
    draftLayouts[active ?? ""] ?? layouts[active ?? ""],
    windowList.map((item) => item.id),
  )
  const activeLayout = groups.find((tree) => leaves(tree).includes(activeWindow?.id ?? ""))
  const visibleWindows = activeLayout ? leaves(activeLayout) : []
  const tabIds = new Set(groups.map(layoutTab))
  const tabWindows = windowList.filter((window) => tabIds.has(window.id))
  const activeTab = activeLayout ? layoutTab(activeLayout) : null
  const draggedLayout = groups.find((tree) => layoutTab(tree) === draggedWindow)
  for (const id of visibleWindows) {
    if (active && !openWindows.some((item) => item.id === id))
      openWindows.push({ id, sessionId: active })
  }
  const geometry = activeLayout
    ? layoutGeometry(activeLayout, gridSize.width, gridSize.height)
    : { panes: {}, dividers: [] }
  const workspaceReady = Boolean(data?.enabled) && !loading
  useEffect(() => {
    const grid = gridRef.current
    if (!grid) return
    // Put away on a phone, the grid measures nothing. The panes keep the
    // size they had, so coming back changes nothing a shell could see.
    const measure = () => {
      if (grid.clientWidth > 0 && grid.clientHeight > 0)
        setGridSize({ width: grid.clientWidth, height: grid.clientHeight })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(grid)
    measure()
    return () => observer.disconnect()
  }, [workspaceReady])

  const droppedWindows = openWindows.filter((window) => dropped[window.id])
  const disconnectedWindows = new Set(droppedWindows.map((window) => window.id))
  const disconnectedSessions = new Set(droppedWindows.map((window) => window.sessionId))
  if (
    openWindows.length !== visitedWindows.length ||
    openWindows.some((window, index) => window !== visitedWindows[index])
  ) {
    setVisitedWindows(openWindows)
  }

  const currentDir = activeWindow?.cwd || activeSession?.cwd

  const act = useCallback(
    async (fn: () => Promise<unknown>, failure: string, alsoWindows = false) => {
      try {
        await fn()
        if (alsoWindows) await windows.refresh()
        await refresh()
      } catch (err) {
        notify.error(failure, err)
      }
    },
    [refresh, windows],
  )

  // On a phone the two chords move between panes, since there is no rail or
  // column to put away: the first press shows it, the second goes back.
  const toggleRail = () => {
    if (phone) setPane(pane === "sessions" ? "terminal" : "sessions")
    else if (pair) setChoice(showRail ? "neither" : "sessions")
    else setShowRail(!showRail)
  }
  const pickPane = (next: PhonePane) => {
    if (next === "terminal" && !terminalShown) focusOnShow.current = true
    if (next === "files" || next === "git") {
      setToolsTab(next)
      setToolsSeen(true)
    }
    setPane(next)
  }
  const toggleTools = () => {
    if (phone) pickPane(pane === "files" || pane === "git" ? "terminal" : toolsTab)
    else if (pair) setChoice(showTools ? "neither" : "tools")
    else setShowTools(!showTools)
  }

  const select = (session: TerminalWorkspace) => {
    setRemembered(session.id)
    // Picking a session on a phone is asking for its shell. The emulator is
    // not there to take the keyboard until the pane is drawn.
    if (phone && pane !== "terminal") {
      focusOnShow.current = true
      setPane("terminal")
    }
    focusPaneRef.current?.()
  }
  useEffect(() => {
    if (!terminalShown || !focusOnShow.current) return
    focusOnShow.current = false
    focusPaneRef.current?.()
  }, [terminalShown, active])
  const showWindow = (id: string) => {
    if (active) setRememberedWindows((windows) => ({ ...windows, [active]: id }))
  }
  const clearWindowDrag = () => {
    setDraggedWindow(null)
    setDropTarget(null)
  }
  useEffect(() => {
    const clear = () => {
      setDraggedWindow(null)
      setDropTarget(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") clear()
    }
    window.addEventListener("dragend", clear)
    window.addEventListener("drop", clear)
    window.addEventListener("keydown", onKey)
    window.addEventListener("blur", clear)
    return () => {
      window.removeEventListener("dragend", clear)
      window.removeEventListener("drop", clear)
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("blur", clear)
    }
  }, [active])
  const updateLayouts = (change: (current: TerminalLayout[]) => TerminalLayout[]) => {
    if (!active) return
    const next = change(draftLayoutsRef.current[active] ?? groups)
    setLayouts((previous) => ({ ...previous, [active]: next }))
    // A divider may still hold a pointer while a menu moves a pane. Its final
    // release must commit the updated membership as well as the ratio.
    if (draftLayoutsRef.current[active]) {
      draftLayoutsRef.current = { ...draftLayoutsRef.current, [active]: next }
      setDraftLayouts(draftLayoutsRef.current)
    }
  }
  const detachPane = (id: string) => {
    updateLayouts((current) => detachWindow(current, id))
    showWindow(id)
    focusPaneRef.current?.()
  }
  const dockWindow = (source: string, target: string, direction: SplitDirection) => {
    const added = groups.find((tree) => layoutTab(tree) === source)
    if (
      !added ||
      leaves(added).includes(target) ||
      !canSplit(geometry.panes[target], direction, added)
    )
      return
    updateLayouts((current) => dockLayout(current, source, target, direction, crypto.randomUUID()))
    showWindow(source)
    focusPaneRef.current?.()
  }

  // Closing a shell asks nothing first, for the same reason the API route
  // carries no typed phrase: it is an everyday act, and a dialog in front of
  // an everyday act stops being read and starts being dismissed.
  const closeSession = (session: TerminalWorkspace) =>
    act(async () => {
      await del(`/terminal/${encodeURIComponent(session.id)}`)
      if (active === session.id) setRemembered("")
    }, "Could not close that session")

  const openWindow = async (direction?: SplitDirection, agent?: "codex" | "claude") => {
    if (!active || !activeWindow || !data?.persistent || creatingRef.current) return
    if (direction && !canSplit(geometry.panes[activeWindow.id], direction)) return
    creatingRef.current = true
    setCreating(true)
    try {
      const created = await post<{ id: string; name: string }>(
        `/terminal/${encodeURIComponent(active)}/windows`,
        { sourceWindowId: activeWindow.id, agent },
      )
      const revision = (windowRevisionRef.current[active] ?? 0) + 1
      windowRevisionRef.current[active] = revision
      // Creation succeeded even if the next listing loses the network. Apply
      // its id immediately so a retry cannot create a second agent or lose the
      // requested split while that already-running PTY waits for a poll.
      setWindowLists((previous) => ({
        ...previous,
        [active]: [
          ...(previous[active] ?? windowList).filter((item) => item.id !== created.id),
          { id: created.id, name: created.name ?? "Terminal", index: windowList.length },
        ],
      }))
      setLayouts((previous) => {
        const current = reconcileLayouts(
          draftLayoutsRef.current[active] ?? previous?.[active],
          windowList.map((item) => item.id),
        )
        const next = direction
          ? current.map((tree) =>
              splitLayout(tree, activeWindow.id, created.id, direction, crypto.randomUUID()),
            )
          : [...current, { window: created.id }]
        const updated = reconcileLayouts(next, [...windowList.map((item) => item.id), created.id])
        if (draftLayoutsRef.current[active]) {
          draftLayoutsRef.current = { ...draftLayoutsRef.current, [active]: updated }
          setDraftLayouts(draftLayoutsRef.current)
        }
        return { ...previous, [active]: updated }
      })
      setRemembered(active)
      setRememberedWindows((previous) => ({ ...previous, [active]: created.id }))
      refresh()
      void get<Window[]>(`/terminal/${encodeURIComponent(active)}/windows`)
        .then((list) => {
          if (revision === windowRevisionRef.current[active])
            setWindowLists((previous) => ({ ...previous, [active]: list }))
        })
        .catch(() => {
          /* The poll retries without removing the created pane. */
        })
    } catch (err) {
      notify.error(
        agent
          ? `Could not open ${agent === "codex" ? "Codex" : "Claude"}`
          : "Could not open a window",
        err,
      )
    } finally {
      creatingRef.current = false
      setCreating(false)
    }
  }
  // An agent starts in the shell you are looking at, as if you had typed it
  // there. Only a terminal already holding a program gets a window of its own:
  // typed into an editor or another agent, the command would be its input.
  const launchAgent = (agent: keyof typeof AGENTS) => {
    if (!activeWindow) return
    if (windowActivity(activeWindow, activity[activeWindow.id]).busy) {
      void openWindow(undefined, agent)
      return
    }
    actionsRef.current?.run(AGENTS[agent].command)
  }
  const changeSplit = (id: string, ratio: number, commit: boolean) => {
    if (!active) return
    const current = draftLayoutsRef.current[active] ?? groups
    const next = current.map((tree) => resizeLayout(tree, id, ratio))
    if (commit) {
      setLayouts((previous) => ({ ...previous, [active]: next }))
      const copy = { ...draftLayoutsRef.current }
      delete copy[active]
      draftLayoutsRef.current = copy
    } else draftLayoutsRef.current = { ...draftLayoutsRef.current, [active]: next }
    setDraftLayouts(draftLayoutsRef.current)
  }
  const updateWindow = (id: string, next: Record<string, unknown>, failure: string) => {
    if (!active) return
    void act(
      () =>
        patch(`/terminal/${encodeURIComponent(active)}/windows/${encodeURIComponent(id)}`, next),
      failure,
      true,
    )
  }
  const closeWindow = (id: string) => {
    if (!active || !activeSession) return
    // The last window is the session, so closing it closes the session.
    if (windowList.length === 1) {
      void closeSession(activeSession)
      return
    }
    void act(
      async () => {
        await del(`/terminal/${encodeURIComponent(active)}/windows/${encodeURIComponent(id)}`)
        windowRevisionRef.current[active] = (windowRevisionRef.current[active] ?? 0) + 1
        setWindowLists((previous) => ({
          ...previous,
          [active]: (previous[active] ?? []).filter((item) => item.id !== id),
        }))
        if (activeWindow?.id === id) {
          const sibling =
            windowList.find((item) => item.id !== id && visibleWindows.includes(item.id)) ??
            windowList.find((item) => item.id !== id)
          if (sibling) showWindow(sibling.id)
        }
      },
      "Could not close that window",
      true,
    ).then(() => focusPaneRef.current?.())
  }

  const toggleImmersive = useCallback(() => {
    if (immersive) {
      setImmersive(false)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    } else {
      setImmersive(true)
      void workspaceRef.current?.requestFullscreen?.().catch(() => {})
    }
  }, [immersive, workspaceRef])

  const step = <T,>(items: T[], current: number, by: number): T | undefined =>
    items.length
      ? items[(((current + by) % items.length) + items.length) % items.length]
      : undefined
  const navigation: Partial<Record<ShortcutAction, () => void>> = {
    "session.new": () => void openSession(),
    "session.next": () => {
      const next = step(
        sessions,
        sessions.findIndex((item) => item.id === active),
        1,
      )
      if (next) select(next)
    },
    "session.prev": () => {
      const previous = step(
        sessions,
        sessions.findIndex((item) => item.id === active),
        -1,
      )
      if (previous) select(previous)
    },
    "window.new": () => void openWindow(),
    "window.next": () => {
      const next = step(
        tabWindows,
        tabWindows.findIndex((item) => item.id === activeTab),
        1,
      )
      if (next) showWindow(next.id)
    },
    "window.prev": () => {
      const previous = step(
        tabWindows,
        tabWindows.findIndex((item) => item.id === activeTab),
        -1,
      )
      if (previous) showWindow(previous.id)
    },
    "window.close": () => activeWindow && closeWindow(activeWindow.id),
    "pane.next": () => {
      const next = step(visibleWindows, visibleWindows.indexOf(activeWindow?.id ?? ""), 1)
      if (next) showWindow(next)
    },
    "workspace.rail": toggleRail,
    "workspace.tools": toggleTools,
  }
  for (const direction of ["left", "right", "up", "down"] as const) {
    navigation[`pane.split.${direction}`] = () => void openWindow(direction)
    navigation[`pane.focus.${direction}`] = () => {
      const next = neighbour(geometry.panes, activeWindow?.id ?? "", direction)
      if (next) showWindow(next)
    }
  }
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9] as const) {
    navigation[`session.${n}`] = () => sessions[n - 1] && select(sessions[n - 1])
    navigation[`window.${n}`] = () => tabWindows[n - 1] && showWindow(tabWindows[n - 1].id)
  }
  useEffect(() => {
    navigationRef.current = navigation
  })
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const inTerminal = Boolean(target?.closest(".xterm"))
      const nothingFocused =
        !target || target === document.body || target === document.documentElement
      if (!inTerminal && !nothingFocused) return
      const action = actionFor(event, "navigation", keymap())
      const handler = action ? navigationRef.current[action] : undefined
      if (
        !handler ||
        document.querySelector(
          "[role=dialog][data-state=open], [role=alertdialog][data-state=open]",
        )
      )
        return
      event.preventDefault()
      event.stopPropagation()
      handler()
      focusPaneRef.current?.()
    }
    window.addEventListener("keydown", onKey, { capture: true })
    return () => window.removeEventListener("keydown", onKey, { capture: true })
  }, [])

  if (loading)
    return (
      <Page fill="workspace">
        <h1 className="sr-only">Terminal</h1>
        <LoadingPanel rows={4} plain className={WORKBENCH_WAITING} />
      </Page>
    )
  // Only when there is nothing to show. A listing that fails while the
  // dashboard restarts must not take the workbench down with it: the shells
  // are still running, and each pane reconnects to its own on its own.
  if (error && !data)
    return (
      <Page>
        <h1 className="sr-only">Terminal</h1>
        <MissingOrError
          error={error}
          onRetry={refresh}
          size="page"
          canConfigure={can("system.admin")}
        />
      </Page>
    )
  // Turned off is a switch on the Configuration page, so the screen is the
  // product's one for a missing thing and its step is the way to that switch,
  // not the name of an environment variable.
  if (!data?.enabled)
    return (
      <Page>
        <h1 className="sr-only">Terminal</h1>
        <MissingScreen
          missing={moduleOff(
            { name: "The web terminal", thing: "terminal", setting: "Features" },
            can("system.admin"),
          )}
        />
      </Page>
    )

  // Give the tab strip first claim on the header in a narrow terminal.
  const compactActions = gridSize.width < 30 * rem
  const terminalHeader = (
    <>
      {/* The two column toggles double as pane switches on a short screen. */}
      <WorkspaceToggle
        active={showRail}
        onClick={toggleRail}
        label={showRail ? "Hide the sessions rail" : "Show the sessions rail"}
        action="workspace.rail"
        icon={showRail ? SidebarLeftClose : SidebarLeftOpen}
        className={phone && !compact ? "hidden" : undefined}
      />
      {active ? (
        <WindowStrip
          windows={tabWindows}
          activeId={activeTab}
          activity={activity}
          disconnected={disconnectedWindows}
          onSelect={(id) => {
            if (id !== activeTab) showWindow(id)
            focusPaneRef.current?.()
          }}
          onReorder={(id, position) => updateWindow(id, { position }, "Could not move that window")}
          onNew={() => void openWindow()}
          newDisabled={creating || !data.persistent}
          onClose={closeWindow}
          onDragStart={setDraggedWindow}
          onDragEnd={clearWindowDrag}
        />
      ) : (
        <span className="min-w-0 flex-1 truncate px-2 text-xs font-medium text-muted-foreground">
          Terminal
        </span>
      )}
      <div className="flex shrink-0 items-center gap-0.5 pointer-coarse:ml-auto pointer-coarse:min-h-11 pointer-coarse:gap-1">
        {!compactActions &&
          AGENT_IDS.map((agent) => (
            <IconAction
              key={agent}
              label={AGENTS[agent].name}
              tooltip={
                <>
                  Run <span className="font-mono">{AGENTS[agent].command}</span> in this terminal
                </>
              }
              disabled={!activeWindow || creating}
              onClick={() => launchAgent(agent)}
            >
              <ProductGlyph id={AGENTS[agent].logo} className="size-4" />
            </IconAction>
          ))}
        <SplitMenu
          disabled={!activeWindow || creating || !data.persistent}
          tabWindows={tabWindows}
          activeTab={activeTab}
          activity={activity}
          pane={geometry.panes[activeWindow?.id ?? ""]}
          groups={groups}
          onClose={() => focusPaneRef.current?.()}
          split={(direction) => void openWindow(direction)}
          dock={(id, direction) => activeWindow && dockWindow(id, activeWindow.id, direction)}
        />
        <TerminalActionsMenu
          disabled={!activeWindow}
          launchers={
            compactActions
              ? AGENT_IDS.map((agent) => ({
                  key: agent,
                  label: `Run ${AGENTS[agent].name}`,
                  group: "Run in this terminal",
                  hint: <span className="font-mono wrap-anywhere">{AGENTS[agent].command}</span>,
                  run: () => launchAgent(agent),
                  disabled: creating,
                }))
              : undefined
          }
          copy={() => actionsRef.current?.copy()}
          save={() => actionsRef.current?.save()}
          clear={() => actionsRef.current?.clear()}
          shortcuts={() => actionsRef.current?.shortcuts()}
          folder={
            currentDir
              ? { href: `/files?path=${encodeURIComponent(currentDir)}`, internal: true }
              : undefined
          }
        />
        <IconAction
          variant="ghost"
          size="icon-sm"
          label={immersive ? "Leave fullscreen (Esc)" : "Fullscreen"}
          onClick={toggleImmersive}
        >
          {immersive ? (
            <FullscreenClose className="size-3.5" />
          ) : (
            <Fullscreen className="size-3.5" />
          )}
        </IconAction>
        <WorkspaceToggle
          active={showTools}
          onClick={toggleTools}
          label={showTools ? "Hide files & git" : "Show files & git"}
          action="workspace.tools"
          icon={showTools ? SidebarRightClose : SidebarRightOpen}
          className={phone && !compact ? "hidden" : "pointer-fine:ml-0.5"}
        />
      </div>
    </>
  )

  return (
    <Page fill="workspace" className="gap-2">
      {/* A workbench draws no page header, so its name is said, not drawn. */}
      <h1 className="sr-only">Terminal</h1>
      {data.persistenceError && (
        <div className="px-2 pt-2">
          <Notice icon={ShieldOff} tone="danger" live="alert" title="New terminals are unavailable">
            {data.persistenceError}. Existing sessions keep running on the server.
          </Notice>
        </div>
      )}
      {data.login.error && (
        <div className="px-2 pt-2">
          <Notice icon={ShieldOff} tone="danger" title="No account to log in as">
            {data.login.error} Set <code className="font-mono">JD_TERMINAL_USER</code> to an account
            that exists.
          </Notice>
        </div>
      )}
      <TerminalFrame
        ref={rowRef}
        rail={left.value}
        tools={right.value}
        immersive={immersive}
        paneBar={paneBar}
        onShortChange={setShort}
      >
        {ruler}
        <div className="flex min-h-0 min-w-0 flex-1">
          {/* Always drawn and hidden by a class, so the filter typed into it
              is still there after a look at the shell. */}
          <div
            className={cn(
              "relative flex min-w-0",
              phone ? "flex-1" : "w-(--jd-rail) shrink-0 border-r border-hairline",
              (phone ? pane !== "sessions" : !showRail) && "hidden",
            )}
          >
            <SessionRail
              sessions={sessions}
              activeId={active}
              activity={activity}
              disconnected={disconnectedSessions}
              onSelect={select}
              onClose={closeSession}
              onNew={() => void openSession()}
            />
            <ResizeHandle
              side="left"
              label="Sessions panel width"
              value={left.value}
              min={left.min}
              max={left.max}
              onChange={(px, commit) => setRailWidth(left.fit(px), commit)}
              onReset={resetRailWidth}
              className={cn("absolute inset-y-0 -right-1 z-sticky", phone ? "lg:hidden" : "block")}
            />
          </div>

          <div
            data-slot="terminal-pane"
            className={cn(TERMINAL_COLUMN, !terminalShown && "hidden")}
          >
            <PaneHeader className="min-h-10 shrink-0 flex-wrap gap-1 py-0.5 @max-2xs/terminal:compact-toolbar pointer-coarse:min-h-12 pointer-coarse:gap-y-0 pointer-coarse:py-0">
              {terminalHeader}
            </PaneHeader>
            <div
              ref={gridRef}
              className="relative min-h-0 min-w-0 flex-1 overflow-hidden"
              aria-label="Terminal panes"
            >
              {openWindows.map((window) => {
                const rect = window.sessionId === active ? geometry.panes[window.id] : undefined
                const focused = window.id === activeWindow?.id
                const item = windowList.find((item) => item.id === window.id)
                const label = item ? windowLabel(item, activity[window.id]) : "Terminal"
                const state = item ? windowActivity(item, activity[window.id]) : undefined
                return (
                  <div
                    key={window.id}
                    data-terminal-window={window.id}
                    data-focused={focused}
                    className={cn(
                      "absolute flex min-h-0 min-w-0 overflow-hidden",
                      !rect && "hidden",
                      visibleWindows.length > 1 && focused && "ring-1 ring-primary/60 ring-inset",
                    )}
                    style={
                      rect
                        ? { left: rect.x, top: rect.y, width: rect.width, height: rect.height }
                        : undefined
                    }
                    onPointerDownCapture={() => {
                      if (!focused && rect) showWindow(window.id)
                    }}
                    onFocusCapture={() => {
                      if (!focused && rect) showWindow(window.id)
                    }}
                    onDragOverCapture={(event) => {
                      if (!event.dataTransfer.types.includes(TERMINAL_WINDOW_DRAG)) return
                      event.preventDefault()
                      event.stopPropagation()
                      if (!rect || !draggedLayout || leaves(draggedLayout).includes(window.id)) {
                        event.dataTransfer.dropEffect = "none"
                        setDropTarget(null)
                        return
                      }
                      const box = event.currentTarget.getBoundingClientRect()
                      const direction = dropDirection(
                        { x: box.x, y: box.y, width: box.width, height: box.height },
                        event.clientX,
                        event.clientY,
                      )
                      if (!direction) return
                      const blocked = !canSplit(rect, direction, draggedLayout)
                      event.dataTransfer.dropEffect = blocked ? "none" : "move"
                      setDropTarget((previous) =>
                        previous?.window === window.id &&
                        previous.direction === direction &&
                        previous.blocked === blocked
                          ? previous
                          : { window: window.id, direction, blocked },
                      )
                    }}
                    onDragLeaveCapture={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                        setDropTarget((previous) =>
                          previous?.window === window.id ? null : previous,
                        )
                    }}
                    onDropCapture={(event) => {
                      if (!event.dataTransfer.types.includes(TERMINAL_WINDOW_DRAG)) return
                      event.preventDefault()
                      event.stopPropagation()
                      const source = event.dataTransfer.getData(TERMINAL_WINDOW_DRAG)
                      const box = event.currentTarget.getBoundingClientRect()
                      const direction = dropDirection(
                        { x: box.x, y: box.y, width: box.width, height: box.height },
                        event.clientX,
                        event.clientY,
                      )
                      if (source === draggedWindow && direction)
                        dockWindow(source, window.id, direction)
                      clearWindowDrag()
                    }}
                  >
                    <XtermPane
                      flush
                      hideToolbar
                      actionsRef={actionsRef}
                      path={`/terminal/${window.id}/attach`}
                      terminalSessionId={window.id}
                      active={focused}
                      visible={Boolean(rect) && terminalShown}
                      layoutSize={rect}
                      headerContent={
                        rect && visibleWindows.length > 1 ? (
                          <>
                            <button
                              className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left text-xs focus-ring-inset"
                              onClick={() => {
                                showWindow(window.id)
                                focusPaneRef.current?.()
                              }}
                              aria-label={`Focus terminal ${label}`}
                              aria-pressed={focused}
                            >
                              <ProgramMark
                                process={
                                  item ? windowProgram(item, activity[window.id]) : undefined
                                }
                              />
                              <span className="min-w-0 flex-1 truncate">{label}</span>
                              <ActivityMark
                                working={Boolean(state?.working)}
                                disconnected={disconnectedWindows.has(window.id)}
                              />
                            </button>
                            <IconAction
                              variant="ghost"
                              size="icon-sm"
                              label={`Open pane ${label} as separate window`}
                              onClick={() => detachPane(window.id)}
                            >
                              <External className="size-3.5" />
                            </IconAction>
                            <IconAction
                              variant="ghost"
                              size="icon-sm"
                              label={`Close pane ${label}`}
                              onClick={() => closeWindow(window.id)}
                            >
                              <Cross className="size-3" />
                            </IconAction>
                          </>
                        ) : undefined
                      }
                      cwd={focused ? currentDir : undefined}
                      onOpenFiles={(path) => router.push(`/files?path=${encodeURIComponent(path)}`)}
                      focusRef={focusPaneRef}
                      className="min-h-0 min-w-0 flex-1"
                      onActivity={(state) => {
                        setActivity((prev) => ({ ...prev, [window.id]: state }))
                        setDropped((prev) =>
                          prev[window.id] ? { ...prev, [window.id]: false } : prev,
                        )
                      }}
                      onExit={() => {
                        setDropped((prev) => ({ ...prev, [window.id]: true }))
                        setActivity((prev) => {
                          if (!(window.id in prev)) return prev
                          const next = { ...prev }
                          delete next[window.id]
                          return next
                        })
                        void windows.refresh()
                        void refresh()
                      }}
                      onToggleFullscreen={toggleImmersive}
                      fullscreenActive={immersive}
                    />
                    {rect && visibleWindows.length > 1 && focused && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 z-sticky ring-1 ring-ring ring-inset"
                      />
                    )}
                    {rect && dropTarget?.window === window.id && (
                      <SplitDropOverlay
                        direction={dropTarget.direction}
                        blocked={dropTarget.blocked}
                      />
                    )}
                  </div>
                )
              })}
              {geometry.dividers.map((divider) => (
                <SplitDivider
                  key={divider.id}
                  divider={divider}
                  onChange={(ratio, commit) => changeSplit(divider.id, ratio, commit)}
                />
              ))}
              {!activeWindow && active && <LoadingPanel rows={4} />}
              {!activeWindow && !active && (
                <Pane flush className="flex-1">
                  <EmptyState
                    className="flex-1"
                    icon={TerminalWindow}
                    title="No sessions yet"
                    description={
                      data.persistent
                        ? "Sessions keep running on the server until you close them, even with nobody connected or the dashboard restarting or rebuilding."
                        : "Restore restart protection before opening a terminal."
                    }
                    action={
                      <Button
                        size="sm"
                        disabled={!data.persistent}
                        onClick={() => void openSession()}
                      >
                        <Plus className="size-4" />
                        Open session
                      </Button>
                    }
                  />
                </Pane>
              )}
            </div>
          </div>

          {toolsSeen && (
            <div
              className={cn(
                "relative flex min-w-0 flex-col",
                phone ? "flex-1" : "w-(--jd-tools) shrink-0 border-l border-hairline",
                (phone ? pane !== "files" && pane !== "git" : !showTools) && "hidden",
              )}
            >
              <ResizeHandle
                side="right"
                label="Files and git panel width"
                value={right.value}
                min={right.min}
                max={right.max}
                onChange={(px, commit) => setToolsWidth(right.fit(px), commit)}
                onReset={resetToolsWidth}
                className={cn("absolute inset-y-0 -left-1 z-sticky", phone ? "lg:hidden" : "block")}
              />
              <WorkspaceTools
                visible={phone ? pane === "files" || pane === "git" : showTools}
                dir={currentDir}
                tab={toolsTab}
                onTab={phone ? undefined : setToolsTab}
                onChangedCount={setChanged}
              />
            </div>
          )}
        </div>
        {paneBar && (
          <PaneBar
            className="lg:block"
            label="Terminal"
            stops={paneStops(changed)}
            active={pane}
            onPick={pickPane}
          />
        )}
      </TerminalFrame>
    </Page>
  )
}

function SplitMenu({
  disabled,
  tabWindows,
  activeTab,
  activity,
  pane,
  groups,
  onClose,
  split,
  dock,
}: {
  disabled: boolean
  tabWindows: Window[]
  activeTab: string | null
  activity: Record<string, TerminalActivity>
  pane: Rect | undefined
  groups: TerminalLayout[]
  onClose: () => void
  split: (direction: SplitDirection) => void
  dock: (id: string, direction: SplitDirection) => void
}) {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Split terminal" disabled={disabled}>
              <SplitGlyph />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>Split terminal</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onClose()
        }}
      >
        <DropdownMenuLabel>Split focused terminal</DropdownMenuLabel>
        {(["left", "right", "up", "down"] as const).map((direction) => (
          <DropdownMenuItem
            key={direction}
            disabled={!canSplit(pane, direction)}
            onSelect={() => split(direction)}
          >
            Split {direction}
          </DropdownMenuItem>
        ))}
        {tabWindows.some((window) => window.id !== activeTab) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Move window into split</DropdownMenuLabel>
            {tabWindows
              .filter((window) => window.id !== activeTab)
              .map((window) => (
                <DropdownMenuSub key={window.id}>
                  <DropdownMenuSubTrigger>
                    {windowLabel(window, activity[window.id])}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    {(["left", "right", "up", "down"] as const).map((direction) => (
                      <DropdownMenuItem
                        key={direction}
                        disabled={
                          !canSplit(
                            pane,
                            direction,
                            groups.find((tree) => layoutTab(tree) === window.id),
                          )
                        }
                        onSelect={() => dock(window.id, direction)}
                      >
                        Split {direction}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              ))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function WorkspaceToggle({
  active,
  onClick,
  label,
  action,
  icon: Icon,
  className,
}: {
  active: boolean
  onClick: () => void
  label: string
  action?: ShortcutAction
  icon: React.ComponentType<{ className?: string }>
  className?: string
}) {
  const map = useKeymap()
  const chord = action ? map[action] : undefined
  return (
    <IconAction
      type="button"
      label={label}
      tooltip={chord ? `${label} · ${formatChord(chord)}` : label}
      aria-pressed={active}
      className={cn(
        "shrink-0 rounded-md p-0 pointer-fine:size-7",
        active ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
        className,
      )}
      onClick={onClick}
    >
      <Icon />
    </IconAction>
  )
}
