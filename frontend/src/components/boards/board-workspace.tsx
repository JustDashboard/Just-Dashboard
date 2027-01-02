"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Link from "@/components/link"
import { useRouter } from "next/navigation"
import { drainBoardSaves } from "@/lib/board/save"
import { createEditorDraftStore } from "@/lib/editor-drafts"
import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  Excalidraw,
  Footer,
  getCommonBounds,
  hashElementsVersion,
  isLinearElement,
  reconcileElements,
  restoreElements,
  serializeAsJSON,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw"
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  ExcalidrawProps,
} from "@excalidraw/excalidraw/types"
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile"
import type {
  ExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/excalidraw/element/types"
import "@excalidraw/excalidraw/index.css"
import "./board-touch.css"
import {
  ArrowLeft,
  CloudUpload,
  Cross,
  Database,
  FloppyDisk,
  Plus,
  RefreshClockwise,
  Servers,
  Trash,
} from "@/components/icons"
import { useConfirm } from "@/components/confirm-dialog"
import { IconAction } from "@/components/icon-action"
import { Page, WORKBENCH_WAITING } from "@/components/page"
import { PaneHeader } from "@/components/panel"
import { WholeScreen } from "@/components/shell/whole-screen"
import { SidePanel } from "@/components/side-panel"
import { usePhoneScreen } from "@/hooks/use-mobile"
import { ProductLogo } from "@/components/product-logo"
import { WorkbenchHeader } from "@/components/workbench-header"
import { EmptyNote, EmptyState, ErrorState } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { Status, type DotTone } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DiscardDialog } from "@/components/discard-guard"
import { VerbMenu, type Verb } from "@/components/verbs"
import { sectionHref } from "@/components/database/engine"
import { ApiError, del, get, put } from "@/lib/api"
import { dashboardResource, embeddable } from "@/lib/board/embeds"
import { EXCALIDRAW_ASSETS } from "@/lib/vendored"
import { isTypingTarget, OWNER_SELECTOR } from "@/lib/keys"
import { arrowOf, MOVE_STEP, panned, type Direction } from "@/components/map/canvas-keys"
import { MoveBar } from "@/components/move-bar"
import { BOARD_FILE_TYPES, shownFileIds } from "@/lib/board/files"
import type { Board, BoardSaved, BoardScene } from "@/lib/board/boards"
import type { DbFleet, DeployProject } from "@/lib/types"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { useColumnRoom } from "@/hooks/use-column-width"
import { BoardMenus } from "@/components/boards/board-menus"
import { listOf } from "@/components/boards/drawing-list"
import { LiveCard, LiveCardProvider } from "@/components/boards/live-card"
import { useBoardFiles } from "@/components/boards/use-board-files"
import { useBoardLibrary } from "@/components/boards/use-board-library"
import { useBoardLive } from "@/components/boards/use-board-live"
import { ProjectFavicon } from "@/components/project-mark"

type SaveState = "saved" | "pending" | "saving" | "error" | "unnamed" | "conflict" | "missing"

/** The save state as the head bar says it: a dot in the state's colour and its words. */
const SAVE_WORDS: Record<SaveState, { tone: DotTone; label: string }> = {
  saved: { tone: "running", label: "Saved on this server" },
  pending: { tone: "notice", label: "Unsaved changes" },
  saving: { tone: "notice", label: "Saving…" },
  error: { tone: "danger", label: "Save failed" },
  unnamed: { tone: "warning", label: "Name the drawing to save it" },
  conflict: { tone: "warning", label: "Changed in another tab" },
  missing: { tone: "danger", label: "This drawing was deleted — changes can’t be saved" },
}

type Snapshot = {
  elements: readonly OrderedExcalidrawElement[]
  appState: AppState
  files: BinaryFiles
  signature: string
}

type DrawingDraft = {
  board: Board
  name: string
  savedName: string
  scene: Snapshot | null
  savedSignature: string | null
  revision: number
  state: SaveState
  stopped: "conflict" | "missing" | null
}
const drawingDrafts = createEditorDraftStore<DrawingDraft>()

// Excalidraw calls onChange for every pointer move and selection, and a scene
// can carry megabytes of image data. Element versions and the appState fields
// a saved file keeps say whether anything worth saving changed; the whole
// scene is serialized only when it is saved.
function signature(elements: Snapshot["elements"], appState: AppState) {
  return `${hashElementsVersion(elements)}:${serializeAsJSON([], appState, {}, "local")}`
}

/**
 * What a drawing opens on: the draft kept here, or the one the server holds.
 * Neither keeps where it was scrolled to, so it opens on what is drawn. From
 * the plane's origin a phone, which sees a third of a desk's width, opened on
 * blank paper.
 */
function opening(draft: Snapshot | null | undefined, scene: BoardScene) {
  const drawn = draft
    ? JSON.parse(serializeAsJSON(draft.elements, draft.appState, draft.files, "local"))
    : scene
  return { ...drawn, scrollToContent: true } as ExcalidrawInitialDataState
}

/**
 * The scene as it is stored: Excalidraw's file format, with its deleted
 * elements kept and its images left to the file store. A deletion is an
 * element at a newer version; dropped from the save, as Excalidraw's own
 * export drops it, a merge with an editor that had not seen it yet put the
 * element back. The server forgets one a day after it was deleted. A file of
 * a type the store refuses stays in the scene, as every file used to.
 */
function sceneBody(snapshot: Snapshot): BoardScene {
  const scene = JSON.parse(serializeAsJSON([], snapshot.appState, {}, "local")) as BoardScene
  scene.elements = snapshot.elements.map((element) =>
    isLinearElement(element) ? { ...element, lastCommittedPoint: null } : element,
  )
  const shown = shownFileIds(snapshot.elements)
  scene.files = Object.fromEntries(
    Object.entries(snapshot.files).filter(
      ([id, file]) => shown.has(id) && !BOARD_FILE_TYPES.has(file.mimeType),
    ),
  )
  return scene
}

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string
  }
}

if (typeof window !== "undefined") window.EXCALIDRAW_ASSET_PATH = EXCALIDRAW_ASSETS

/**
 * One drawing, in the workbench frame the terminal, Files and Git share: one
 * frame held to the window, a head bar, and the canvas under it. The head
 * reads left to right as back, the drawing's name and whether it is saved,
 * then the one verb (Add server item) and a menu for the rest. From `lg` the
 * frame is rounded and stands in the page's gutter; below it the frame is
 * the screen.
 *
 * A drawing that is not there is not a failure: it is said as an empty state
 * with the product's mark and the way back to the drawings.
 */
export default function BoardWorkspace({ id }: { id: number }) {
  const [board, setBoard] = useState<Board | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [attempt, setAttempt] = useState(0)
  const valid = Number.isSafeInteger(id) && id >= 1

  useEffect(() => {
    if (!valid) return
    let cancelled = false
    drawingDrafts
      .settled(String(id))
      .then(() => get<Board>(`/boards/${id}`))
      .then((data) => {
        if (!cancelled) setBoard(data)
      })
      .catch((cause) => {
        if (cancelled) return
        const draft = drawingDrafts.get(String(id))
        if (draft) {
          const missing = cause instanceof ApiError && cause.code === "board_not_found"
          drawingDrafts.set(
            String(id),
            {
              ...draft,
              state: missing ? "missing" : "error",
              stopped: missing ? "missing" : draft.stopped,
            },
            drawingDrafts.generation(),
          )
          setBoard(draft.board)
        } else setError(cause instanceof Error ? cause : new Error(String(cause)))
      })
    return () => {
      cancelled = true
    }
  }, [id, valid, attempt])

  // An address that names no drawing, whether because the number is no
  // drawing's or because it is no number.
  const absent =
    !valid ||
    (error instanceof ApiError && (error.code === "board_not_found" || error.status === 404))
  if (absent)
    return (
      <Page rise>
        <h1 className="sr-only">Drawing</h1>
        <EmptyState
          mark={<ProductLogo id="excalidraw" size="lg" />}
          title="This drawing is not here"
          description="It may have been deleted, or the address is not a drawing's. The drawings that are still there are on the Excalidraw page."
          action={
            <Button size="sm" asChild>
              <Link href="/excalidraw">
                <ArrowLeft />
                Back to drawings
              </Link>
            </Button>
          }
        />
      </Page>
    )
  if (error)
    return (
      <Page rise>
        <h1 className="sr-only">Drawing</h1>
        {/* Reading a drawing changes nothing, so it is always worth asking again. */}
        <ErrorState
          error={error}
          retryable
          onRetry={() => {
            setError(null)
            setAttempt((held) => held + 1)
          }}
        />
        <Link
          href="/excalidraw"
          className="inline-flex items-center gap-1.5 self-start rounded-sm text-body font-medium focus-ring hover:underline"
        >
          <ArrowLeft className="size-3.5" />
          Back to drawings
        </Link>
      </Page>
    )
  if (!board)
    return (
      <Page fill="workspace">
        <h1 className="sr-only">Drawing</h1>
        <LoadingPanel plain className={WORKBENCH_WAITING} />
      </Page>
    )
  // The shell keeps its tabs until the drawing can supply its own Back button.
  return (
    <>
      <WholeScreen />
      <LoadedBoard key={board.id} board={board} />
    </>
  )
}

/**
 * The arrows on a drawing with nothing selected slide it (T10), as they do
 * the map and a database's diagram. Excalidraw moves a selection with them
 * itself (1px, 5px with Shift) and has nothing for them otherwise: it slides
 * by Page Up and Page Down alone. So this answers only where Excalidraw did
 * not — no selection, no text being written, no dialog or menu of its own
 * open — and the drawing is never slid out of sight.
 */
function slideScene(api: ExcalidrawImperativeAPI | null, event: React.KeyboardEvent) {
  const direction = arrowOf(event)
  if (!api || !direction || isTypingTarget(event.target)) return
  // Excalidraw's confirmations (Reset the canvas, the overwrite on Open) are
  // dialogs its app state does not name, and a key pressed in one still
  // comes up through here.
  if ((event.target as Element).closest?.(OWNER_SELECTOR)) return
  const state = api.getAppState()
  if (
    Object.values(state.selectedElementIds).some(Boolean) ||
    state.editingTextElement ||
    state.newElement ||
    state.openDialog ||
    state.openMenu ||
    state.openPopup
  )
    return
  event.preventDefault()
  const zoom = state.zoom.value
  const elements = api.getSceneElements()
  const fence =
    elements.length > 0
      ? (() => {
          const [minX, minY, maxX, maxY] = getCommonBounds(elements)
          return {
            bounds: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
            size: { width: state.width, height: state.height },
          }
        })()
      : undefined
  // Excalidraw draws a scene point at (point + scroll) × zoom.
  const next = panned(
    { x: state.scrollX * zoom, y: state.scrollY * zoom, zoom },
    direction,
    event.shiftKey,
    fence,
  )
  api.updateScene({
    appState: { scrollX: next.x / zoom, scrollY: next.y / zoom },
    captureUpdate: CaptureUpdateAction.NEVER,
  })
}

/** Excalidraw's own step for Shift and an arrow, with no grid. */
const EXCALIDRAW_SHIFT_STEP = 5

/**
 * The selection a step the way `direction` points, by a single press of a
 * Move button (WCAG 2.5.7): the keys' longer step (`MOVE_STEP.large`), as
 * the map and a database's Diagram take it. Excalidraw moves a selection
 * only by a drag or its arrows, and only its arrows carry what goes with it
 * (the text in a shape, what is in a frame, the arrows bound to it), none of
 * which it exports. So the press is made of its arrows: as many of them as
 * the step takes, sent to its canvas, then let go as a key is, which is
 * when it binds the arrows again.
 */
function nudgeSelection(
  api: ExcalidrawImperativeAPI | null,
  canvas: Element | null,
  direction: Direction,
) {
  if (!api || !canvas) return
  const state = api.getAppState()
  const key =
    direction.x < 0
      ? "ArrowLeft"
      : direction.x > 0
        ? "ArrowRight"
        : direction.y < 0
          ? "ArrowUp"
          : "ArrowDown"
  // On a grid an arrow alone is a cell, and Shift a pixel; without one Shift
  // is the longer of its two steps.
  const grid = state.gridModeEnabled ? state.gridSize : 0
  const shiftKey = !grid
  const presses = Math.max(1, Math.round(MOVE_STEP.large / (grid || EXCALIDRAW_SHIFT_STEP)))
  for (let press = 0; press < presses; press++) {
    canvas.dispatchEvent(
      new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }),
    )
  }
  document.dispatchEvent(new KeyboardEvent("keyup", { key, shiftKey, bubbles: true }))
}

function LoadedBoard({ board }: { board: Board }) {
  const { rowRef, width, rem } = useColumnRoom()
  const router = useRouter()
  const { can } = useAuth()
  const canWrite = can("service.control")
  const { confirm, dialog } = useConfirm()
  const [retained] = useState(() => drawingDrafts.get(String(board.id)))
  const [owner] = useState(() => drawingDrafts.generation())
  const [name, setName] = useState(retained?.name ?? board.name)
  const [saveState, setSaveState] = useState<SaveState>(retained?.state ?? "saved")
  const [leaving, setLeaving] = useState<string | null>(null)
  const [insertOpen, setInsertOpen] = useState(false)
  const [projects, setProjects] = useState<DeployProject[]>([])
  const [databases, setDatabases] = useState<DbFleet["connections"]>([])
  const [catalogError, setCatalogError] = useState<Error | null>(null)
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null)
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  // Whether anything is selected, for the Move buttons under the canvas.
  const [selecting, setSelecting] = useState(false)
  // Once the live room has been joined, saves merge with the stored scene
  // instead of refusing a revision another editor moved on: the editors are
  // drawing together, and each sees the other's changes as they are made.
  const mergeRef = useRef(false)
  const nameRef = useRef(retained?.name ?? board.name)
  const savedNameRef = useRef(retained?.savedName ?? board.name)
  const sceneRef = useRef<Snapshot | null>(retained?.scene ?? null)
  const savedSignatureRef = useRef<string | null>(retained?.savedSignature ?? null)
  const revisionRef = useRef(retained?.revision ?? board.revision)
  const stoppedRef = useRef<"conflict" | "missing" | null>(retained?.stopped ?? null)
  const abandonedRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const savingRef = useRef<Promise<boolean> | null>(null)
  const errorToastRef = useRef<string | number | undefined>(undefined)
  const cardCountRef = useRef(0)
  const files = useBoardFiles(board.id, board.fileIds)
  const onLibraryChange = useBoardLibrary(api, canWrite)

  // sonner's dismiss() with no id clears every toast on the page.
  const clearSaveError = useCallback(() => {
    if (errorToastRef.current === undefined) return
    notify.dismiss(errorToastRef.current)
    errorToastRef.current = undefined
  }, [])

  // Dirty is whatever the server does not have yet, so typing a name back to
  // what it was, or a blank name restored on blur, leaves nothing to save.
  const isDirty = useCallback(
    () =>
      nameRef.current.trim() !== savedNameRef.current ||
      (sceneRef.current !== null && sceneRef.current.signature !== savedSignatureRef.current),
    [],
  )

  const retain = useCallback(
    (state: SaveState) => {
      const key = String(board.id)
      if (abandonedRef.current || !isDirty()) {
        drawingDrafts.forget(key, owner)
        return
      }
      drawingDrafts.set(
        key,
        {
          board,
          name: nameRef.current,
          savedName: savedNameRef.current,
          scene: sceneRef.current,
          savedSignature: savedSignatureRef.current,
          revision: revisionRef.current,
          state,
          stopped: stoppedRef.current,
        },
        owner,
      )
    },
    [board, isDirty, owner],
  )

  // Another editor's changes, from the live room or merged in by a save.
  // They are theirs to save: a drawing that had nothing unsaved before them
  // still has nothing, or every editor in the room would save every change.
  const applyRemote = useCallback(
    (remote: readonly ExcalidrawElement[]) => {
      const api = apiRef.current
      if (!api) return
      const clean =
        sceneRef.current === null || sceneRef.current.signature === savedSignatureRef.current
      api.updateScene({
        elements: reconcileElements(
          api.getSceneElementsIncludingDeleted(),
          restoreElements(remote, null) as RemoteExcalidrawElement[],
          api.getAppState(),
        ),
        captureUpdate: CaptureUpdateAction.NEVER,
      })
      const elements = api.getSceneElementsIncludingDeleted()
      if (clean) savedSignatureRef.current = signature(elements, api.getAppState())
      void files.read(api, elements)
    },
    [files],
  )

  const flush = useCallback(async (): Promise<boolean> => {
    if (timerRef.current) clearTimeout(timerRef.current)
    if (savingRef.current) return savingRef.current
    const task = drainBoardSaves(isDirty, async () => {
      if (owner !== drawingDrafts.generation() || stoppedRef.current || abandonedRef.current)
        return false
      const title = nameRef.current.trim()
      if (!title) {
        setSaveState("unnamed")
        return false
      }
      const snapshot = sceneRef.current
      setSaveState("saving")
      // The images go first: a scene naming a file the server lacks would
      // draw a hole for everyone else until this editor sent it.
      return (snapshot ? files.upload(snapshot.elements, snapshot.files) : Promise.resolve())
        .then(() =>
          put<BoardSaved>(`/boards/${board.id}`, {
            name: title,
            scene: snapshot ? sceneBody(snapshot) : board.scene,
            revision: revisionRef.current,
            ...(mergeRef.current && { merge: true }),
          }),
        )
        .then((saved) => {
          revisionRef.current = saved.revision
          savedNameRef.current = saved.name
          if (snapshot) savedSignatureRef.current = snapshot.signature
          files.settle(saved.fileIds)
          if (saved.remoteElements?.length) applyRemote(saved.remoteElements as ExcalidrawElement[])
          clearSaveError()
          setSaveState(!isDirty() ? "saved" : nameRef.current.trim() ? "pending" : "unnamed")
          retain("pending")
          return true
        })
        .catch((cause) => {
          if (cause instanceof ApiError && cause.code === "board_conflict") {
            stoppedRef.current = "conflict"
            setSaveState("conflict")
          } else if (cause instanceof ApiError && cause.code === "board_not_found") {
            stoppedRef.current = "missing"
            setSaveState("missing")
          } else {
            setSaveState("error")
            clearSaveError()
            errorToastRef.current = notify.error("Drawing was not saved", cause)
          }
          retain(stoppedRef.current ?? "error")
          return false
        })
    })
    savingRef.current = task
    drawingDrafts.track(String(board.id), task, owner)
    try {
      return await task
    } finally {
      if (savingRef.current === task) savingRef.current = null
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [applyRemote, board.id, board.scene, clearSaveError, files, isDirty, owner, retain])

  const changed = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current)
    retain(stoppedRef.current ?? "pending")
    if (stoppedRef.current || abandonedRef.current) return
    if (!isDirty()) {
      if (!savingRef.current) setSaveState("saved")
      return
    }
    if (!nameRef.current.trim()) {
      setSaveState("unnamed")
      return
    }
    setSaveState("pending")
    timerRef.current = setTimeout(() => void flush(), 900)
  }, [flush, isDirty, retain])

  const live = useBoardLive({
    boardId: board.id,
    api,
    canWrite,
    onScene: applyRemote,
    onFiles: () => {
      if (apiRef.current)
        void files.read(apiRef.current, apiRef.current.getSceneElementsIncludingDeleted())
    },
    onDeleted: () => {
      stoppedRef.current = "missing"
      setSaveState("missing")
      retain("missing")
    },
  })
  useEffect(() => {
    if (live.joined) mergeRef.current = true
  }, [live.joined])

  const { broadcast, announceFiles } = live
  const onChange: NonNullable<ExcalidrawProps["onChange"]> = useCallback(
    (elements, appState, held) => {
      const next = signature(elements, appState)
      // The first call is the scene as Excalidraw restored it. Comparing with
      // the stored JSON instead made every visit a save, which bumped the
      // revision and put anyone else looking at the board into a conflict.
      const first = savedSignatureRef.current === null
      if (first) savedSignatureRef.current = next
      const previous = sceneRef.current?.signature ?? savedSignatureRef.current
      sceneRef.current = { elements, appState, files: held, signature: next }
      setSelecting(Object.values(appState.selectedElementIds).some(Boolean))
      // The images stored apart are read once the scene they belong to is
      // there; another editor's are read as their elements arrive.
      if (first && apiRef.current) void files.read(apiRef.current, elements)
      if (!canWrite || next === previous) return
      changed()
      broadcast()
      // A failure here is retried by the save, which says so.
      files.upload(elements, held).then(announceFiles, () => {})
    },
    [announceFiles, broadcast, canWrite, changed, files],
  )

  const renderEmbeddable: NonNullable<ExcalidrawProps["renderEmbeddable"]> = useCallback(
    (element) => {
      const resource = dashboardResource(element.link)
      return resource ? <LiveCard resource={resource} href={element.link!} /> : null
    },
    [],
  )

  useEffect(() => {
    // Excalidraw's library site sends an added pack back to the tab of this
    // name, so it lands in the open editor rather than in a second one.
    window.name = "just-dashboard-excalidraw"
  }, [])

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (abandonedRef.current || (!isDirty() && !savingRef.current)) return
      event.preventDefault()
    }
    window.addEventListener("beforeunload", warn)
    return () => {
      window.removeEventListener("beforeunload", warn)
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [flush, isDirty])

  useEffect(() => {
    // Excalidraw's own Ctrl+S writes a .excalidraw file to disk (it is turned
    // off below); on a board the operator means this server. The physical key
    // stands in on a non-Latin layout, where Russian's S key reports "ы".
    const save = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
      const key = event.key.toLowerCase()
      if (key !== "s" && (/^[a-z]$/.test(key) || event.code !== "KeyS")) return
      event.preventDefault()
      void flush()
    }
    window.addEventListener("keydown", save)
    return () => window.removeEventListener("keydown", save)
  }, [flush])

  const loadCatalog = useCallback(async () => {
    const [projectResult, databaseResult] = await Promise.allSettled([
      get<DeployProject[]>("/deploy/", { log: false }),
      get<DbFleet>("/databases/fleet"),
    ])
    if (projectResult.status === "fulfilled") {
      setProjects(projectResult.value.filter((project) => !project.archivedAt))
    }
    if (databaseResult.status === "fulfilled") setDatabases(databaseResult.value.connections)
    setCatalogError(
      projectResult.status === "rejected" || databaseResult.status === "rejected"
        ? new Error("Some server resources could not be loaded")
        : null,
    )
  }, [])

  const insertCard: InsertResource = (kind, link, resourceId) => {
    const api = apiRef.current
    if (!api || !canWrite) return
    const state = api.getAppState()
    const offset = (cardCountRef.current++ % 5) * 34
    // The middle of what is on screen, in scene units: scroll alone ignored
    // zoom, so a card inserted while zoomed out landed off to one side.
    const center = viewportCoordsToSceneCoords(
      { clientX: state.offsetLeft + state.width / 2, clientY: state.offsetTop + state.height / 2 },
      state,
    )
    // An embed, which `renderEmbeddable` draws as a live card. Excalidraw
    // builds no embed from a skeleton, but one is a rectangle by another type.
    // The colours are the cards' from before, for the list's thumbnail and an
    // exported image, which draw the shape and not the card.
    const [card] = convertToExcalidrawElements([
      {
        type: "rectangle",
        x: center.x - 140 + offset,
        y: center.y - 56 + offset,
        width: 280,
        height: 112,
        backgroundColor: "#1e293b",
        strokeColor: "#a5d8ff",
        fillStyle: "solid",
        roughness: 0,
        link,
        customData: { justDashboard: { kind, resourceId } },
      },
    ])
    api.updateScene({
      elements: [...api.getSceneElements(), { ...card, type: "embeddable" } as ExcalidrawElement],
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    })
    setInsertOpen(false)
  }

  // A save that cannot go through used to make Back and card links do
  // nothing at all; now leaving is a choice the operator makes.
  async function go(href: string) {
    if ((await flush()) && !isDirty()) router.push(href)
    else setLeaving(href)
  }

  const onLinkOpen: NonNullable<ExcalidrawProps["onLinkOpen"]> = (element, event) => {
    const link = element.link
    const click = event.detail.nativeEvent
    if (
      link?.startsWith("/") &&
      !link.startsWith("//") &&
      !click.ctrlKey &&
      !click.metaKey &&
      !click.shiftKey
    ) {
      event.preventDefault()
      void go(link)
    }
  }

  function restoreName() {
    const next = nameRef.current.trim() || savedNameRef.current
    if (next === nameRef.current) return
    nameRef.current = next
    setName(next)
    changed()
  }

  async function remove() {
    // Best effort: a save that fails must not keep a board from being deleted,
    // and the confirmation names the saved board, which may differ from an unsaved edit.
    await flush()
    const title = savedNameRef.current
    confirm({
      title: "Delete drawing",
      description: `Delete “${title}” and everything drawn on it? This cannot be undone.`,
      confirmLabel: "Delete drawing",
      action: async () => {
        abandonedRef.current = true
        drawingDrafts.forget(String(board.id), owner)
        if (timerRef.current) clearTimeout(timerRef.current)
        try {
          await del(`/boards/${board.id}`)
        } catch (cause) {
          if (!(cause instanceof ApiError && cause.code === "board_not_found")) {
            abandonedRef.current = false
            changed()
            throw cause
          }
        }
        router.push("/excalidraw")
      },
    })
  }

  const stopped = saveState === "conflict" || saveState === "missing"
  const openInsert = () => {
    void loadCatalog()
    setInsertOpen(true)
  }
  // Everything but the one verb. Saving is in here because the drawing saves
  // itself a moment after every change and on Ctrl+S; the item is for the
  // reader who wants to see it happen.
  const verbs: Verb[] = [
    ...(canWrite
      ? [
          {
            key: "save",
            label: "Save now",
            icon: FloppyDisk,
            disabled: stopped,
            run: () => void flush(),
          },
        ]
      : []),
    { key: "reload", label: "Reload", icon: RefreshClockwise, run: () => window.location.reload() },
    ...(can("destructive")
      ? [{ key: "delete", label: "Delete drawing", icon: Trash, danger: true, run: remove }]
      : []),
  ]
  // At a narrow measure, even a short save message needs the space under
  // both Back and Add. Keep the same status region while its text changes.
  const ownLine = width > 0 && width < 32 * rem
  const status = (
    <DrawingStatus
      saveState={saveState}
      canWrite={canWrite}
      onRetry={() => void flush()}
      peers={live.peers.map((p) => p.name || p.user)}
    />
  )

  return (
    <Page fill="workspace">
      <div
        ref={rowRef}
        data-slot="drawing-workspace"
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card"
      >
        <WorkbenchHeader
          className={ownLine ? "compact-toolbar" : undefined}
          back={{ label: "Back to Excalidraw", onClick: () => void go("/excalidraw") }}
          heading={`Drawing: ${name.trim() || board.name}`}
          mark={<ProductLogo id="excalidraw" size="sm" className="@max-lg:hidden" />}
          name={
            <Input
              aria-label="Drawing name"
              value={name}
              maxLength={100}
              readOnly={!canWrite}
              onChange={(event) => {
                setName(event.target.value)
                nameRef.current = event.target.value
                changed()
              }}
              onBlur={restoreName}
              // Keep the name beside its save state. Without the mark on
              // phones, the field needs the full gap after Back.
              className={cn(
                "[field-sizing:content] h-8 w-auto max-w-full min-w-0 border-transparent bg-transparent px-2 text-body font-semibold shadow-none @max-lg:pl-0 @lg:-ml-2 @lg:max-w-80",
                // A name that cannot be edited is a name, not a field.
                canWrite ? "hover:border-input" : "dark:bg-transparent",
              )}
            />
          }
          state={!ownLine && status}
          tools={ownLine && status}
          command={
            // Nothing added to a drawing another tab changed could be saved,
            // so until it is read again the one verb is to read it again.
            saveState === "conflict" ? (
              <Button size="sm" onClick={() => window.location.reload()}>
                <RefreshClockwise />
                Reload
              </Button>
            ) : (
              canWrite && (
                <Button
                  size="sm"
                  aria-label="Add server item"
                  aria-expanded={insertOpen}
                  onClick={insertOpen ? () => setInsertOpen(false) : openInsert}
                >
                  <Plus />
                  <span className="@max-lg:hidden">Add server item</span>
                  <span className="@lg:hidden">Add</span>
                </Button>
              )
            )
          }
          menu={<VerbMenu label="Drawing actions" verbs={verbs} />}
        />
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <div
            ref={canvasRef}
            data-slot="drawing-canvas"
            className="min-h-0 min-w-0 flex-1"
            aria-label={`${name} drawing canvas`}
            onKeyDown={(event) => slideScene(apiRef.current, event)}
          >
            <LiveCardProvider open={(href) => void go(href)}>
              <Excalidraw
                initialData={opening(retained?.scene, board.scene)}
                excalidrawAPI={(next) => {
                  apiRef.current = next
                  setApi(next)
                }}
                onChange={onChange}
                onLinkOpen={onLinkOpen}
                onLibraryChange={onLibraryChange}
                onPointerUpdate={live.onPointerUpdate}
                isCollaborating={live.peers.length > 0}
                validateEmbeddable={embeddable}
                renderEmbeddable={renderEmbeddable}
                name={name}
                theme="dark"
                UIOptions={{ canvasActions: { saveToActiveFile: false } }}
                viewModeEnabled={!canWrite}
              >
                <BoardMenus
                  canWrite={canWrite}
                  onSave={() => void flush()}
                  onAddServerItem={openInsert}
                  onDescribe={() =>
                    apiRef.current?.updateScene({
                      appState: { openDialog: { name: "ttd", tab: "text-to-diagram" } },
                    })
                  }
                />
                {/* What is selected moves by a press too, for a pointer that
                    cannot drag. In Excalidraw's own foot, where its zoom and
                    undo are, and only while something is selected; a phone's
                    Excalidraw has no such foot, as the maps leave theirs out. */}
                {canWrite && selecting && (
                  <Footer>
                    <MoveBar
                      name="the selection"
                      onMove={(direction) =>
                        nudgeSelection(
                          apiRef.current,
                          canvasRef.current?.querySelector(".excalidraw-container") ?? null,
                          direction,
                        )
                      }
                      // Apart from the undo and redo beside it, as Excalidraw sets its own.
                      className="ml-2.5"
                    />
                  </Footer>
                )}
              </Excalidraw>
            </LiveCardProvider>
          </div>
          {canWrite && (
            <ServerItems
              open={insertOpen}
              projects={projects}
              databases={databases}
              failed={Boolean(catalogError)}
              onRetry={loadCatalog}
              onClose={() => setInsertOpen(false)}
              onInsert={insertCard}
            />
          )}
        </div>
      </div>
      {dialog}
      <DiscardDialog
        open={leaving !== null}
        onStay={() => setLeaving(null)}
        title="Leave without saving?"
        stay="Stay"
        discard="Leave without saving"
        onDiscard={() => {
          abandonedRef.current = true
          drawingDrafts.forget(String(board.id), owner)
          if (leaving) router.push(leaving)
        }}
      >
        Your latest changes to this drawing are not on the server. Leaving discards them.
      </DiscardDialog>
    </Page>
  )
}

function DrawingStatus({
  saveState,
  canWrite,
  onRetry,
  peers,
}: {
  saveState: SaveState
  canWrite: boolean
  onRetry: () => void
  peers: string[]
}) {
  const said = SAVE_WORDS[saveState]
  return (
    // The narrow toolbar reserves a full control even with a mouse. Keep
    // the canvas still when a failed save adds the retry button. On a line of
    // its own there, its dot stands under the arrow of Back.
    <span className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-3 @max-lg:min-h-[max(44px,1.5rem)] @max-lg:pl-3.5 pointer-coarse:min-h-11">
      <span role="status" className="flex min-w-0">
        <Status
          tone={said.tone}
          label={said.label}
          className="min-w-0 font-normal wrap-anywhere whitespace-normal"
        />
      </span>
      {saveState === "error" && canWrite && (
        <Button variant="outline" size="xs" onClick={onRetry}>
          Try again
        </Button>
      )}
      {peers.length > 0 && (
        <Status
          tone="running"
          live
          label={`Live with ${listOf(peers)}`}
          className="min-w-0 font-normal wrap-anywhere whitespace-normal text-muted-foreground"
        />
      )}
    </span>
  )
}

type InsertResource = (kind: "server" | "project" | "database", link: string, id?: number) => void

function ServerItems({
  open,
  projects,
  databases,
  failed,
  onRetry,
  onClose,
  onInsert,
}: {
  open: boolean
  projects: DeployProject[]
  databases: DbFleet["connections"]
  failed: boolean
  onRetry: () => void
  onClose: () => void
  onInsert: InsertResource
}) {
  const phone = usePhoneScreen()
  if (!phone && !open) return null
  const choices = (
    <div className="space-y-4 p-2">
      {failed && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 pt-1 text-hint text-warning">
          Some of this server could not be read.
          <Button variant="outline" size="xs" onClick={onRetry}>
            Try again
          </Button>
        </p>
      )}
      <section>
        <h3 className="eyebrow px-2 pt-1 pb-1.5">Host</h3>
        <ResourceButton
          icon={Servers}
          title="This server"
          detail="Dashboard overview"
          onClick={() => onInsert("server", "/")}
        />
      </section>
      <section>
        <h3 className="eyebrow px-2 pt-1 pb-1.5">Deployments</h3>
        {projects.length === 0 && <EmptyNote dense>No projects yet.</EmptyNote>}
        {projects.map((project) => (
          <ResourceButton
            key={project.id}
            icon={CloudUpload}
            projectId={project.id}
            title={project.name}
            detail={project.enabled ? "Active project" : "Paused project"}
            onClick={() => onInsert("project", `/deploy/${project.id}`, project.id)}
          />
        ))}
      </section>
      <section>
        <h3 className="eyebrow px-2 pt-1 pb-1.5">Databases</h3>
        {databases.length === 0 && <EmptyNote dense>No saved connections yet.</EmptyNote>}
        {databases.map((database) => (
          <ResourceButton
            key={database.id}
            icon={Database}
            title={database.name}
            detail={`${database.driver} · ${database.ok ? "reachable" : "unreachable"}`}
            onClick={() => onInsert("database", sectionHref(database.id), database.id)}
          />
        ))}
      </section>
    </div>
  )
  // Keep the canvas mounted so the chosen item lands at its current pan and zoom.
  if (phone) {
    return (
      <SidePanel
        open={open}
        title="Add from this server"
        backLabel="Back"
        initialFocus="heading"
        bodyClassName="p-0"
        onOpenChange={(next) => {
          if (!next) onClose()
        }}
      >
        {choices}
      </SidePanel>
    )
  }
  return (
    <aside
      className="flex min-h-0 w-80 shrink-0 flex-col border-l border-hairline bg-card"
      aria-label="Server items"
    >
      <PaneHeader className="h-10 py-0 pl-3">
        <h2 className="min-w-0 flex-1 truncate text-body font-medium">Add from this server</h2>
        <IconAction label="Close" onClick={onClose}>
          <Cross />
        </IconAction>
      </PaneHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">{choices}</div>
    </aside>
  )
}

function ResourceButton({
  icon: Icon,
  projectId,
  title,
  detail,
  onClick,
}: {
  icon: React.ComponentType<{ className?: string }>
  /** A project, drawn by its website's icon where it has one. */
  projectId?: number
  title: string
  detail: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left focus-ring-inset transition-colors hover:bg-row-hover"
    >
      <ProjectFavicon
        projectId={projectId}
        className="size-4"
        fallback={<Icon className="size-4 shrink-0 text-muted-foreground" />}
      />
      <span className="min-w-0">
        <span className="block truncate text-body font-medium">{title}</span>
        <span className="block truncate text-hint text-muted-foreground">{detail}</span>
      </span>
    </button>
  )
}
