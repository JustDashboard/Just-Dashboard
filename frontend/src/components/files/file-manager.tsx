"use client"

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { useReducedMotion } from "@/components/shell/motion-pause"
import { useMarquee } from "@/components/files/use-marquee"
import { entryPress, rangePaths } from "@/components/files/selection"
import { FolderOpen, Information, Location } from "@/components/icons"
import { notify } from "@/lib/toast"
import { reapply } from "@/lib/current-row"
import { get, put } from "@/lib/api"
import { cn } from "@/lib/utils"
import { BREAKPOINTS, useShortTouch } from "@/lib/breakpoints"
import type { FileBookmark, FileEntry, FileListing, FilePlaces } from "@/lib/types"
import { useSessionState, useViewState } from "@/lib/view-state"
import { usePanelSize } from "@/lib/panel-size"
import { useFilePlaces } from "@/components/files/file-places"
import { fileColumns, PLACES, DETAILS } from "@/lib/workspace-columns"
import { useColumnWidth } from "@/hooks/use-column-width"
import { SidePanel } from "@/components/side-panel"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useConfirm } from "@/components/confirm-dialog"
import { Page } from "@/components/page"
import { FileEditorSheet } from "@/components/files/file-editor"
import { defaultFolderColour, folderColourOf } from "@/components/file-icon"
import {
  FolderColourProvider,
  validFolderColour,
  type FolderColour,
} from "@/components/folder-colours"
import { useEntryHandlers } from "@/components/files/entry-handlers"
import { FilesSidebar } from "@/components/files/files-sidebar"
import type { TileSize } from "@/components/files/grid-view"
import { ImageEditorSheet } from "@/components/files/image-editor"
import { MediaViewer } from "@/components/files/media-viewer"
import { useFolderNavigation } from "@/components/files/use-folder-navigation"
import { useScopedNavigation } from "@/components/files/use-scoped-navigation"
import { useEditing, useReveal, type Reveal } from "@/components/files/use-scope-reveal"
import { isPlaceTop, scopedName, scopedParent, type ScopeRoot } from "@/components/files/scope"
import {
  HeldPlaceContext,
  useScopedListing,
  useScopeGuard,
  type HeldPlace,
} from "@/components/files/scope-guard"
import { moveIndex, type MoveKey } from "@/components/files/keymap"
import { FilesShortcuts } from "@/components/files/shortcuts-dialog"
import { PaneBar, type PaneStop } from "@/components/phone-panes"
import { PermissionsDialog } from "@/components/files/permissions-dialog"
import { PreviewPanel } from "@/components/files/preview-panel"
import { useServerContextFeed } from "@/components/files/server-context"
import { useLinkedFile } from "@/components/files/linked-file"
import { AudioQueueHost } from "@/components/files/audio-queue"
import { QuickOpen, type FileSearchMode } from "@/components/files/quick-open"
import type { FileActions, RowCaps } from "@/components/files/file-actions"
import { usePrompt } from "@/components/prompt-dialog"
import type { HeldClip } from "@/components/files/os-clipboard"
import { useConflicts } from "@/components/files/conflict-dialog"
import { useFileUndo, useUndoShortcut } from "@/components/files/use-file-undo"
import { collectInput, useUploads } from "@/components/files/uploads"
import { useFolderFollow, useFollowedListing } from "@/components/files/live-folder"
import { baseOf, cleanPath, isWithin, mediaKind, parentOf } from "@/components/files/media"
import { startPathDrag, useDropTarget } from "@/components/files/dnd"
import { useFileOperations, type ActiveEntry } from "@/components/files/use-file-operations"
import { useFilesKeys } from "@/components/files/use-files-keys"
import { useFileManagerVerbs } from "@/components/files/file-manager-verbs"
import { FileManagerStrip } from "@/components/files/file-manager-strip"
import { FileManagerListing } from "@/components/files/file-manager-listing"
import { SymlinkDialog, type Sort, type ViewMode } from "@/components/files/file-manager-parts"
import { ResizeHandle } from "@/components/resize-handle"

type FilesPane = "places" | "folder" | "details"
type FolderVisit = { active: string | null; selected: string[]; scroll: number; view: ViewMode }
type Navigation = ReturnType<typeof useFolderNavigation> & {
  /** Where the server listed the place's top, when held inside one (`use-scoped-navigation.ts`). */
  real?: string
  settle?: (listed: string) => void
  /** Steps back from a folder the server listed outside the place. */
  leave?: (path: string) => void
}

const EMPTY = new Set<string>()

function useFileColumns(prefix: string, path: string | null, customBody: boolean, width: number) {
  const [sidebar, setShowSidebar] = useViewState(`${prefix}.sidebar`, true)
  const [inspector, setInspector] = useViewState(`${prefix}.inspector`, true)
  const [rail, resizeRail, resetRail] = usePanelSize(`${prefix}.rail`, PLACES.base)
  const [details, resizeDetails, resetDetails] = usePanelSize(`${prefix}.inspector`, DETAILS.base)
  // A custom body replaces the command strip. Its picker must stay available.
  const showSidebar = customBody || sidebar
  const {
    single: narrow,
    drawer,
    left,
    right,
  } = fileColumns(width, rail, details, showSidebar, inspector && !customBody)
  // A rotated phone can fit a rail, but the wide strip costs two or three rows.
  const shortTouch = useShortTouch()
  const landscape = shortTouch && width >= BREAKPOINTS.sm && width < BREAKPOINTS.lg
  const single = narrow || landscape
  // Opening a drawer belongs to this folder and leaves the desktop preference alone.
  const [opened, setOpened] = useState<{ path: string | null }>()
  const inDrawer = !single && !customBody && drawer
  if (opened && (!inDrawer || opened.path !== path)) setOpened(undefined)
  const setDrawer = (open: boolean) => setOpened(open ? { path } : undefined)
  return {
    single,
    landscape,
    inDrawer,
    strip: {
      compact: single,
      showSidebar,
      setShowSidebar,
      showInspector: inDrawer ? Boolean(opened) : inspector,
      setShowInspector: inDrawer ? setDrawer : setInspector,
    },
    left: {
      min: left.min,
      max: left.max,
      value: left.value,
      onChange: (px: number, commit?: boolean) => resizeRail(left.fit(px), commit),
      onReset: resetRail,
    },
    right: {
      min: right.min,
      max: right.max,
      value: right.value,
      onChange: (px: number, commit?: boolean) => resizeDetails(right.fit(px), commit),
      onReset: resetDetails,
    },
  }
}

function PlacesPane({
  columns: { single, strip, left },
  pane,
  pending,
  children,
}: {
  columns: ReturnType<typeof useFileColumns>
  pane: FilesPane
  pending?: boolean
  children: ReactNode
}) {
  const shown = single ? pane === "places" : strip.showSidebar
  // Changing roots brings the folder forward on a phone. Let the sidebar
  // finish selecting a path under the new root before it unmounts.
  if (!shown && !pending) return null
  return (
    <div
      className={cn(
        "relative flex min-h-0 min-w-0",
        single ? "flex-1" : "w-(--jd-files-rail) shrink-0 border-r border-hairline",
        !shown && "hidden",
      )}
    >
      {children}
      {!single && (
        <ResizeHandle
          side="left"
          label="Sidebar width"
          {...left}
          className="absolute inset-y-0 -right-1 z-sticky block"
        />
      )}
    </div>
  )
}

function listedEntry(contents: HTMLElement | null, entry: FileEntry | null) {
  return entry
    ? contents?.querySelector<HTMLElement>(`[data-entry-path="${CSS.escape(entry.path)}"]`)
    : null
}

function FileDetails({
  columns: { single, inDrawer, strip, right },
  pane,
  listing,
  active,
  children,
}: {
  columns: ReturnType<typeof useFileColumns>
  pane: FilesPane
  listing: React.RefObject<HTMLElement | null>
  active: FileEntry | null
  children: ReactNode
}) {
  if (inDrawer) {
    return (
      <SidePanel
        open={strip.showInspector}
        onOpenChange={strip.setShowInspector}
        size="sm"
        title="Details"
        initialFocus="body"
        onCloseAutoFocus={(event) => {
          // Moving on to a viewer or editor gives that layer the keyboard.
          if (document.querySelector('[role="dialog"][data-state="open"]')) return
          const row = listedEntry(listing.current, active)
          if (!row || !row.getClientRects().length) return
          event.preventDefault()
          row.scrollIntoView({ block: "nearest" })
          row.focus({ preventScroll: true })
        }}
        bodyClassName="flex flex-col"
      >
        {children}
      </SidePanel>
    )
  }
  if (single ? pane !== "details" : !strip.showInspector) return null
  return (
    <div
      className={cn(
        "relative flex min-h-0 min-w-0 flex-col",
        single
          ? "flex-1 px-[calc(var(--tool-inset,1rem)-1rem)]"
          : "w-(--jd-files-inspector) shrink-0 border-l border-hairline",
      )}
    >
      {!single && (
        <ResizeHandle
          side="right"
          label="Details width"
          {...right}
          className="absolute inset-y-0 -left-1 z-sticky block"
        />
      )}
      {children}
    </div>
  )
}

/**
 * The file manager held inside one place of another page — a container's
 * mounts on its Storage tab. Everything Files does is here; what changes is
 * where it may go and what its side column holds.
 */
/** Where the embedded manager is, and a way to show a folder — or a file chosen in its folder. */
export type ScopeAt = {
  path: string | null
  reveal: (dir: string, entry?: string) => void
}

export type FileManagerScope = {
  /** The place open: where the manager starts and what it may not leave. Null for none. */
  root: ScopeRoot | null
  /** What the embed's remembered furniture is kept under, so it never rearranges /files. */
  storageKey: string
  /** What the phone's pane bar calls the whole and its side column. */
  label: string
  side: {
    label: string
    icon: ReactNode
    /** The side column still has a selection to reveal after switching roots. */
    pending?: boolean
    /**
     * The side column's rows; `opened` brings the folder forward on a phone,
     * and `at` is where the manager is, with a way to take it somewhere.
     */
    content: (opened: () => void, at: ScopeAt) => ReactNode
  }
  /** Drawn in place of the folder, for a place the embedding page shows itself. */
  body?: ReactNode
  /** What the phone's bar calls that body, in place of "Folder". */
  bodyLabel?: string
  /** A line above the rows. */
  notice?: ReactNode
  /** What a refused listing says instead of the server's words. */
  explainError?: (error: Error, retry: () => void) => ReactNode
  /**
   * A file the embedding page opens itself rather than in the editor — a
   * stack's compose file, which has its own view. True when it took it.
   */
  onOpenFile?: (path: string) => boolean
}

/**
 * The Files page's file manager. With no `scope` it is `/files` itself: the
 * address bar holds the folder, the sidebar holds the server's places. With a
 * scope it is the same manager held inside one place of another page.
 */
export function FileManager({ scope }: { scope?: FileManagerScope }) {
  return scope ? <ScopedManager scope={scope} /> : <FilesManager />
}

/** Notes, as Back or Forward sets off, whether the keyboard was on the listing or on nothing. */
function useFocusAfterBack(
  listing: React.RefObject<HTMLElement | null>,
  wanted: React.RefObject<boolean>,
) {
  useEffect(() => {
    // A stable listener survives the synchronous traversal render. It uses
    // only the persistent listing region, never an outgoing render's rows.
    const note = () => {
      wanted.current =
        document.activeElement === document.body ||
        !!listing.current?.contains(document.activeElement)
    }
    // A folder the tab remembers is drawn at the first render that sees the new
    // address, and that can come before popstate. The entry changes ahead of both.
    const navigation = (window as Window & { navigation?: EventTarget }).navigation
    if (!navigation) {
      window.addEventListener("popstate", note, true)
      return () => window.removeEventListener("popstate", note, true)
    }
    const onEntry = (event: Event) => {
      if ((event as Event & { navigationType?: string }).navigationType === "traverse") note()
    }
    navigation.addEventListener("currententrychange", onEntry)
    return () => navigation.removeEventListener("currententrychange", onEntry)
  }, [listing, wanted])
}

/** Saving the starred places, and starring or unstarring one. */
function useBookmarks(places: PollState<FilePlaces>, bookmarks: FileBookmark[]) {
  // The whole list is sent, so what was added and taken away is done to the list as it is now.
  const saveBookmarks = async (next: FileBookmark[]) => {
    try {
      const now = (await places.fresh()).bookmarks
      const byPath = new Map([...now, ...bookmarks, ...next].map((b) => [b.path, b]))
      const paths = [bookmarks, next, now].map((list) => list.map((b) => b.path))
      await put("/files/bookmarks", {
        bookmarks: reapply(paths[0], paths[1], paths[2]).map((path) => byPath.get(path)),
      })
      places.refresh()
    } catch (err) {
      notify.error("Could not save your places", err)
    }
  }
  const toggleStar = (dir: string, name: string) => {
    const has = bookmarks.some((b) => b.path === dir)
    void saveBookmarks(
      has ? bookmarks.filter((b) => b.path !== dir) : [...bookmarks, { path: dir, name }],
    )
  }
  return { saveBookmarks, toggleStar }
}

/** The embedding page's side column, drawn as a component so its handlers stay handlers. */
function SideColumn({
  content,
  opened,
  path,
  reveal,
}: {
  content: FileManagerScope["side"]["content"]
  opened: () => void
} & ScopeAt) {
  return content(opened, { path, reveal })
}

function FilesManager() {
  // Where the machine says to start. The page opens at home rather than at
  // "/", which is the one directory on a Linux server where nothing an
  // operator owns lives. A ?path= from a deep link still wins.
  const params = useSearchParams()
  const places = useFilePlaces()
  // Derived rather than copied into state by an effect: until either the URL
  // or a navigation has said otherwise, the answer *is* whatever the server
  // reports as home. The chosen directory is kept for the tab, so the rail's
  // bare link comes back to the folder being worked in rather than to home.
  const navigation = useFolderNavigation(places.data?.home)
  return (
    <ManagerBody
      places={places}
      navigation={navigation}
      initialPath={params.get("path")}
      initialEntry={params.get("entry")}
    />
  )
}

function ScopedManager({ scope }: { scope: FileManagerScope }) {
  // Read for the folder colours and stars the listing draws, as on /files.
  const places = useFilePlaces()
  const navigation = useScopedNavigation(scope.root?.path ?? null)
  return <ManagerBody places={places} navigation={navigation} scope={scope} />
}

// One object for every row's menu, so a row redraws only when the account changes.
function useRowCaps(): RowCaps {
  const { can } = useAuth()
  const write = can("file.write")
  const destruct = can("destructive")
  const admin = can("system.admin")
  const terminal = can("terminal")
  return useMemo(() => ({ write, destruct, admin, terminal }), [write, destruct, admin, terminal])
}

// Reading register: the workbench owns its scroll boundaries; directory and
// selection counts stay in the listing footer, where they describe the work.
function ManagerBody({
  places,
  navigation,
  scope,
  initialPath = null,
  initialEntry = null,
}: {
  places: PollState<FilePlaces>
  navigation: Navigation
  scope?: FileManagerScope
  initialPath?: string | null
  initialEntry?: string | null
}) {
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  const { prompt, dialog: promptDialog } = usePrompt()
  const conflicts = useConflicts()
  const caps = useRowCaps()
  const { write: canWrite, destruct: canDestruct } = caps
  const reducedMotion = useReducedMotion()
  const [dragging, setDragging] = useState<Set<string>>(EMPTY)
  const rootPath = scope?.root?.path ?? null
  const rootLabel = scope?.root?.label ?? ""
  // The place with where the server says it really is: the scope's own object
  // is new on every render of the page that holds it.
  const root = useMemo<ScopeRoot | null>(
    () => (rootPath === null ? null : { path: rootPath, label: rootLabel, real: navigation.real }),
    [rootPath, rootLabel, navigation.real],
  )
  // The embed keeps its furniture under its own keys: a sort chosen on a
  // container's Storage tab is not a sort chosen on /files.
  const kept = (name: string) => `${scope ? scope.storageKey : "files"}.${name}`

  const path = navigation.path
  const pathRef = useRef(path)
  useEffect(() => {
    pathRef.current = path
  }, [path])

  // The furniture, remembered. A stored "tree" from the version that had a
  // third view falls back to the list.
  const [storedView, setView] = useViewState<string>(kept("view"), "list")
  const view: ViewMode = storedView === "grid" ? "grid" : "list"
  const [tile, setTile] = useViewState<TileSize>(kept("tile"), "md")
  const [showHidden, setShowHidden] = useViewState(kept("hidden"), false)
  const body = scope?.body
  const [rowRef, width] = useColumnWidth()
  const columns = useFileColumns(scope?.storageKey ?? "files", path, Boolean(body), width)
  const { single, left, right, strip } = columns
  const [sort, setSort] = useViewState<Sort>(kept("sort"), { key: "name", dir: "asc" })
  // A column's head: the first press orders by it from the top, the next turns it round.
  const sortBy = (key: Sort["key"]) => ({
    active: sort.key === key,
    descending: sort.key === key && sort.dir === "desc",
    onSort: () => setSort({ key, dir: sort.key === key && sort.dir === "asc" ? "desc" : "asc" }),
  })
  // Where you have just been. Kept in the browser rather than on the server:
  // unlike a starred folder, which is a fact about the machine, this is a
  // property of the last ten minutes at this screen.
  const [recent, setRecent] = useViewState<string[]>(kept("recent"), [])
  const [editing, setEditing] = useEditing(scope?.onOpenFile)
  const [reveal, setReveal] = useState<Reveal | null>(null)
  const [editingImage, setEditingImage] = useState<string | null>(null)
  const [viewing, setViewing] = useState<number | null>(null)
  const [permsEntry, setPermsEntry] = useState<FileEntry | null>(null)
  const [symlinkOpen, setSymlinkOpen] = useState(false)
  const [quickOpen, setQuickOpen] = useState(false)
  const [quickMode, setQuickMode] = useState<FileSearchMode>("names")
  const [searchLocation, setSearchLocation] = useState<{ path: string; line?: number }>()
  const [clip, setClip] = useState<HeldClip | null>(null)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const search = (mode: FileSearchMode) => {
    setQuickMode(mode)
    setQuickOpen(true)
  }
  // Which pane a phone shows. The choice belongs to the folder it was made
  // in: every way of arriving somewhere else — a place, a crumb, Back, a
  // search result — is asking to see that folder, so the listing comes back
  // without an effect to put it there.
  const [picked, setPicked] = useState<{ pane: FilesPane; dir: string | null }>({
    pane: "folder",
    dir: null,
  })
  const pane: FilesPane =
    picked.dir === path && !(body && picked.pane === "details") ? picked.pane : "folder"
  const [visits, setVisits] = useSessionState<Record<string, FolderVisit>>(kept("visits"), {})
  // A directory's explicit selection wins over its remembered visit; neither
  // is allowed to select a path in another directory or a vanished entry.
  const [selection, setSelection] = useState<{ dir: string; paths: Set<string> }>({
    dir: "",
    paths: new Set(),
  })
  const [active, setActive] = useState<ActiveEntry>()
  // Where a Shift-click range starts: the last row clicked or arrowed to.
  const anchor = useRef<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const listingElement = useRef<HTMLDivElement>(null)
  const restored = useRef<string | null>(null)
  const focusAfterNavigation = useRef(false)
  const nameTyping = useRef({ query: "", time: 0, dir: path })
  // Set by the shortcut and taken by the copy, cut or paste event it causes,
  // so only a shortcut the listing owns reaches the system clipboard.
  const pendingClip = useRef<HeldClip | null>(null)
  const pendingPaste = useRef(false)

  // Polled gently: a file that arrived by scp, a deploy that wrote a release,
  // a log that rotated — the listing used to show none of it until the
  // operator navigated away and back. The hidden switch is a parameter of the
  // same resource, refetched in place, rather than a new resource that would
  // blank the rows for a skeleton on every flip.
  // Followed, where the server can watch the folder (`live-folder.ts`): the
  // rows that change arrive by themselves and the listing is not asked again.
  const follow = useFolderFollow(path, showHidden)
  const polled = usePoll(
    (signal) =>
      path === null
        ? Promise.resolve(null as unknown as FileListing)
        : get<FileListing>("/files/list", { path, hidden: showHidden }, signal),
    follow.mode === "off" ? 20_000 : 0,
    [path],
  )
  const listing = useScopedListing(
    useFollowedListing(polled, follow),
    root,
    path,
    navigation.settle,
    navigation.leave,
  )
  const refreshListing = listing.refresh
  useServerContextFeed(path, showHidden, listing.loading ? undefined : listing.data)
  const firstHidden = useRef(true)
  useEffect(() => {
    if (firstHidden.current) {
      firstHidden.current = false
      return
    }
    refreshListing()
  }, [showHidden, refreshListing])
  const reload = useCallback(() => {
    refreshListing()
  }, [refreshListing])

  useEffect(() => {
    if (!path || scope) return
    setRecent((prev) => [path, ...prev.filter((p) => p !== path)].slice(0, 8))
  }, [path, scope, setRecent])

  // Directories first, then the chosen column. Keeping folders grouped is what
  // every file manager does and what makes a long listing navigable.
  const entries = useMemo(
    () => sortEntries(listing.data?.entries ?? [], sort),
    [listing.data, sort],
  )
  const byPath = useMemo(() => new Map(entries.map((e) => [e.path, e])), [entries])
  const visit = path ? visits[path] : undefined
  const selected = useMemo(
    () =>
      new Set(
        [...(selection.dir === path ? selection.paths : (visit?.selected ?? []))].filter((p) =>
          byPath.has(p),
        ),
      ),
    [selection, path, visit, byPath],
  )
  const asked = reveal ?? (initialEntry ? { dir: initialPath, entry: initialEntry } : null)
  const activeEntry =
    active === undefined && asked && path === asked.dir
      ? (byPath.get(asked.entry) ?? null)
      : active?.dir === path
        ? (byPath.get(active.entry?.path ?? "") ?? null)
        : (byPath.get(visit?.active ?? "") ?? null)

  const rememberFolder = useCallback(() => {
    if (!path || listing.data?.path !== path) return
    const scroll = listingElement.current?.querySelector<HTMLElement>(
      "[data-file-scroll], [data-slot='table-container']",
    )
    const snapshot = {
      active: activeEntry?.path ?? null,
      selected: [...selected],
      scroll: scroll?.scrollTop ?? 0,
      view,
    }
    setVisits((previous) => {
      const saved = previous[path]
      if (
        saved &&
        saved.active === snapshot.active &&
        saved.scroll === snapshot.scroll &&
        saved.view === snapshot.view &&
        saved.selected.length === snapshot.selected.length &&
        saved.selected.every((p, i) => p === snapshot.selected[i])
      )
        return previous
      return Object.fromEntries([
        ...Object.entries(previous)
          .filter(([dir]) => dir !== path)
          .slice(-39),
        [path, snapshot],
      ])
    })
  }, [path, listing.data, activeEntry, selected, view, setVisits])

  useFocusAfterBack(listingElement, focusAfterNavigation)

  useEffect(() => {
    // Remember interaction state while it belongs to this folder, before a
    // native history render can replace it with the destination's state.
    rememberFolder()
    const contents = listingElement.current
    let frame: number | undefined
    const onScroll = () => {
      if (frame !== undefined) return
      frame = requestAnimationFrame(() => {
        frame = undefined
        rememberFolder()
      })
    }
    contents?.addEventListener("scroll", onScroll, { capture: true, passive: true })
    return () => {
      contents?.removeEventListener("scroll", onScroll, true)
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [rememberFolder])

  useLayoutEffect(() => {
    if (!listing.data || listing.data.path !== path) {
      restored.current = null
      return
    }
    const key = `${path}:${view}`
    if (restored.current === key) return
    restored.current = key
    anchor.current = activeEntry?.path ?? null
    const scroll = listingElement.current?.querySelector<HTMLElement>(
      "[data-file-scroll], [data-slot='table-container']",
    )
    if (scroll) scroll.scrollTop = visit?.view === view ? visit.scroll : 0
    if (focusAfterNavigation.current) {
      focusAfterNavigation.current = false
      // The browser restores history focus after popstate. Put the listing's
      // focus back on the next frame, after that native restoration finishes.
      requestAnimationFrame(() => {
        const contents = listingElement.current
        if (contents?.dataset.folderPath !== path) return
        const row = listedEntry(contents, activeEntry)
        const focusTarget = row ?? contents
        focusTarget?.focus({ preventScroll: true })
      })
    }
  }, [path, view, listing.data, visit, activeEntry])
  const names = useMemo(() => new Set(entries.map((e) => e.name)), [entries])
  const guard = useScopeGuard(root, byPath)
  // The viewer walks the folder's files in the order the listing shows them.
  const viewable = useMemo(
    () => entries.filter((e) => !e.isDir && !guard.leaves(e)),
    [entries, guard],
  )
  const dimmed = useMemo(() => new Set(clip?.mode === "cut" ? clip.paths : []), [clip])
  const bookmarks = useMemo(() => places.data?.bookmarks ?? [], [places.data])
  const starred = path !== null && bookmarks.some((b) => b.path === path)
  const { colours, defaultColour, setColour, setDefaultColour } = useFolderColours(places)
  // What is being browsed, as an entry: the inspector describes it while
  // nothing in it is chosen, and the strip draws it in its colour.
  const here = useMemo<FileEntry | null>(() => (path === null ? null : folderEntry(path)), [path])
  // The row above the listing that goes up a level — only where up is
  // somewhere the server will list. An install that narrowed JD_FILE_ROOTS
  // used to offer a parent that answered 403. Held inside a place, the
  // place's top is as far up as there is.
  const parentPath = listing.data?.parent ?? (path ? parentOf(path) : null)
  const parent = parentPath !== path ? parentPath : null
  const up = root
    ? path && scopedParent(path, root)
    : parent !== null &&
        (listing.data?.roots ?? places.data?.roots ?? []).some((top) => isWithin(parent, top))
      ? parent
      : null

  // An upload into the browsed folder is a change to the listing; one into
  // another folder shows up when that folder is opened.
  const uploads = useUploads(
    useCallback(
      (dir: string) => {
        if (dir === pathRef.current) reload()
      },
      [reload],
    ),
  )

  // --- selection ---

  const clearSelection = useCallback(() => {
    anchor.current = null
    setSelection({ dir: path ?? "/", paths: new Set() })
  }, [path])
  const setSelected = useCallback(
    (paths: Set<string>) =>
      setSelection((previous) => {
        if (
          previous.dir === path &&
          previous.paths.size === paths.size &&
          [...paths].every((p) => previous.paths.has(p))
        )
          return previous
        return { dir: path ?? "/", paths }
      }),
    [path],
  )
  const toggleSelected = (entry: FileEntry, checked: boolean) => {
    anchor.current = entry.path
    setActive({ dir: path ?? "/", entry })
    // Include a selection restored by Back, without bringing vanished entries back with it.
    const paths = new Set(selected)
    if (checked) paths.add(entry.path)
    else paths.delete(entry.path)
    setSelected(paths)
  }

  const selectRow = (entry: FileEntry, event: React.MouseEvent) => {
    const press = entryPress(event, { single, folder: entry.isDir, selecting: selected.size > 0 })
    if (press === "ignore") return
    if (press === "open") return openEntry(entry)
    const mod = event.ctrlKey || event.metaKey
    if (event.shiftKey && anchor.current) {
      setSelected(
        new Set([
          ...(mod ? selected : []),
          ...rangePaths(
            entries.map((e) => e.path),
            anchor.current,
            entry.path,
          ),
        ]),
      )
    } else if (mod || selected.size > 0) {
      return toggleSelected(entry, !selected.has(entry.path))
    } else {
      anchor.current = entry.path
    }
    setActive({ dir: path ?? "/", entry })
  }

  const marquee = useMarquee({
    scope: `${path}:${view}:${tile}`,
    selected,
    onSelect: setSelected,
    onClear: () => {
      clearSelection()
      setActive({ dir: path ?? "/", entry: null })
      anchor.current = null
    },
  })

  const navigate = useCallback(
    (next: string) => {
      if (cleanPath(next) === path) return
      focusAfterNavigation.current =
        document.activeElement === document.body ||
        !!listingElement.current?.contains(document.activeElement)
      rememberFolder()
      navigation.navigate(next)
      setActive(undefined)
      setViewing(null)
    },
    [path, rememberFolder, navigation],
  )

  /**
   * A place picked from the sidebar. On a phone that sidebar is a pane, and
   * the place may be the folder already open, which changes no path to bring
   * the listing back by; choosing it is still asking to see it.
   */
  const pickPlace = (next: string) => {
    setPicked({ pane: "folder", dir: path })
    navigate(next)
  }

  const revealAt = useReveal({ reveal, setReveal, listingElement, listed: listing.data?.path })
  const revealHere = (dir: string, entry?: string) => {
    setPicked({ pane: "folder", dir: path })
    navigate(revealAt(dir, entry))
    setActive(undefined)
  }
  const viewEntry = useCallback(
    (entry: FileEntry) =>
      guard.checked(entry, () => {
        const index = viewable.findIndex((e) => e.path === entry.path)
        if (index >= 0) setViewing(index)
      }),
    [viewable, guard],
  )

  // A link in a rendered file: a folder is entered, a file is shown where it lives.
  const openPath = useLinkedFile({ path, viewable, viewing, navigate, setViewing, setActive })

  // A tap, a double-click and Enter all pass through the same scope guard.
  const openEntry = useCallback(
    (entry: FileEntry) =>
      guard.checked(entry, () => {
        if (entry.isDir) navigate(entry.path)
        else if (mediaKind(entry.name)) viewEntry(entry)
        else setEditing(entry.path)
      }),
    [navigate, viewEntry, guard, setEditing],
  )

  // --- operations ---

  // Every delete, move, rename and copy below is recorded with how to undo
  // it, for the notice's Undo and for Ctrl+Z (use-file-undo.ts).
  const undo = useFileUndo(reload)
  useUndoShortcut(undo.undoLast)

  /** The server carries a label along with a move and drops it with a delete; this reads that back. */
  const afterLabelledChange = (paths: string[]) => {
    const labelled = Object.keys(colours)
    if (paths.some((p) => labelled.some((k) => isWithin(k, p)))) places.refresh()
  }
  const ops = useFileOperations({
    path,
    entries,
    names,
    selected,
    clip,
    setClip,
    canDestruct,
    reload,
    clearSelection,
    setActive,
    setEditing,
    afterLabelledChange,
    undo,
    uploads,
    prompt,
    confirm,
    conflicts,
  })

  const { saveBookmarks, toggleStar } = useBookmarks(places, bookmarks)

  const actionsFor = (entry: FileEntry): FileActions => ({
    onOpen: () => openEntry(entry),
    onView: () => viewEntry(entry),
    onEdit: () => guard.checked(entry, () => setEditing(entry.path)),
    onRename: () => ops.rename(entry),
    onDuplicate: () => void ops.duplicate(entry),
    onCopy: () => ops.cutCopy("copy", selected.has(entry.path) ? [...selected] : [entry.path]),
    onCut: () => ops.cutCopy("cut", selected.has(entry.path) ? [...selected] : [entry.path]),
    onExtract: () => void ops.extract(entry),
    onPermissions: () => setPermsEntry(entry),
    onDelete: () =>
      selected.has(entry.path) && selected.size > 1 ? ops.bulkDelete() : ops.deleteEntry(entry),
    onDeleteForGood: () =>
      selected.has(entry.path) && selected.size > 1
        ? ops.bulkDelete(true)
        : ops.deleteEntry(entry, true),
    onEditImage: () => guard.checked(entry, () => setEditingImage(entry.path)),
    leaves: guard.leaves(entry),
    // A star is a place in Files' own sidebar: not something a place held here adds.
    onToggleStar: scope ? undefined : () => toggleStar(entry.path, entry.name),
    starred: bookmarks.some((b) => b.path === entry.path),
    colour: folderColourOf(colours, entry.path, entry.name, defaultColour),
    onColour: (colour) => void setColour(entry, colour),
  })

  const filesHref = scope && path ? `/files?path=${encodeURIComponent(path)}` : null
  const verbs = useFileManagerVerbs({
    scoped: !!scope,
    canWrite,
    here,
    entries,
    clipCount: clip ? clip.paths.length : null,
    starred,
    canForward: navigation.canForward,
    up,
    view,
    tile,
    showHidden,
    sort,
    defaultColour,
    folderColour: here
      ? folderColourOf(colours, here.path, here.name, defaultColour)
      : defaultColour,
    forward: navigation.forward,
    navigate,
    reload,
    search,
    setSelected,
    toggleStar,
    setColour: (target, colour) => void setColour(target, colour),
    setDefaultColour: (colour) => void setDefaultColour(colour),
    setView,
    setTile,
    setShowHidden,
    setSort,
    newFolder: ops.newFolder,
    newFile: ops.newFile,
    fetchLink: ops.fetchLink,
    uploadFiles: () => fileInput.current?.click(),
    uploadFolder: () => folderInput.current?.click(),
    paste: () => void ops.paste(),
    filesHref,
  })

  const dragStart = (entry: FileEntry, event: React.DragEvent) => {
    const paths = selected.has(entry.path) ? [...selected] : [entry.path]
    setDragging(new Set(paths))
    if (!selected.has(entry.path)) setSelected(new Set(paths))
    anchor.current = entry.path
    setActive({ dir: path ?? "/", entry })
    startPathDrag(event, paths)
  }

  // Files from the desktop dropped anywhere on the listing land in the folder
  // being browsed; a folder row under the pointer takes them instead.
  const dropZone = useDropTarget({
    dir: canWrite ? path : null,
    paths: false,
    onDropFiles: (transfer, dir) => void ops.dropFiles(transfer, dir),
  })

  const activateEntry = (entry: FileEntry) => {
    setActive((previous) =>
      previous?.dir === path && previous.entry?.path === entry.path
        ? previous
        : { dir: path ?? "/", entry },
    )
  }

  const focusEntry = (entry: FileEntry) => {
    activateEntry(entry)
    requestAnimationFrame(() => {
      const el = listedEntry(listingElement.current, entry)
      el?.scrollIntoView({ block: "nearest" })
      el?.focus({ preventScroll: true })
    })
  }

  /** Vertical arrows follow rendered tile rows, including after a resize. */
  const moveActive = (key: MoveKey, extend: boolean) => {
    if (entries.length === 0) return
    const index = activeEntry ? entries.findIndex((e) => e.path === activeEntry.path) : -1
    const grid = listingElement.current?.querySelector<HTMLElement>("[data-file-grid]")
    const columns = grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").length : 1
    const entry = entries[moveIndex(key, index, entries.length, columns)]
    focusEntry(entry)
    if (extend && anchor.current) {
      setSelected(
        new Set(
          rangePaths(
            entries.map((e) => e.path),
            anchor.current,
            entry.path,
          ),
        ),
      )
    } else {
      anchor.current = entry.path
    }
  }

  useFilesKeys({
    path,
    entries,
    activeEntry,
    selected,
    clip,
    setClip,
    canWrite,
    canDestruct,
    navigation,
    up,
    view,
    nameTyping,
    pendingClip,
    pendingPaste,
    anchor,
    listingElement,
    search,
    reload,
    navigate,
    setShowHidden,
    toggleSelected,
    setSelected,
    clearSelection,
    setActive,
    openEntry,
    viewEntry,
    moveActive,
    focusEntry,
    showShortcuts: () => setShortcutsOpen(true),
    ops,
  })

  const openFileInput = () => fileInput.current?.click()
  const uploadFromInput = (input: HTMLInputElement) => {
    const incoming = collectInput(input.files)
    input.value = ""
    if (path) void ops.handleIncoming(incoming, path)
  }

  const dropInto = canWrite
    ? (paths: string[], dir: string, mode: "move" | "copy") => void ops.movePaths(paths, dir, mode)
    : undefined
  const dropFilesInto = canWrite
    ? (transfer: DataTransfer, dir: string) => void ops.dropFiles(transfer, dir)
    : undefined
  // What every row and tile is handed: one object for the page's life, so a
  // render of the page is not a render of the folder (entry-handlers.ts).
  const entryHandlers = useEntryHandlers({
    onToggle: toggleSelected,
    onSelect: selectRow,
    onFocusEntry: activateEntry,
    onOpen: openEntry,
    onDragStart: dragStart,
    onDropPaths: (paths, dir, mode) => {
      if (guard.into(dir)) void ops.movePaths(paths, dir, mode)
    },
    onDropFiles: (transfer, dir) => {
      if (guard.into(dir)) void ops.dropFiles(transfer, dir)
    },
    actionsFor,
  })

  const panes: PaneStop<FilesPane>[] = [
    scope
      ? { key: "places", label: scope.side.label, icon: scope.side.icon }
      : { key: "places", label: "Places", icon: <Location /> },
    { key: "folder", label: (scope?.body && scope.bodyLabel) || "Folder", icon: <FolderOpen /> },
    ...(scope?.body ? [] : [{ key: "details" as const, label: "Details", icon: <Information /> }]),
  ]

  const surface = (
    <FolderColourProvider colours={colours} defaultColour={defaultColour}>
      <div
        ref={rowRef}
        style={
          {
            "--jd-files-rail": `${left.value}px`,
            "--jd-files-inspector": `${right.value}px`,
          } as React.CSSProperties
        }
        className="@container/files flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card"
      >
        {!body && (
          <FileManagerStrip
            root={root}
            places={places.data}
            recent={recent}
            path={path}
            here={here}
            canWrite={canWrite}
            {...strip}
            navigation={navigation}
            navigate={navigate}
            up={up}
            reload={reload}
            defaultColour={defaultColour}
            setDefaultColour={(c) => void setDefaultColour(c)}
            starred={starred}
            toggleStar={toggleStar}
            search={search}
            view={view}
            setView={setView}
            sort={sort}
            setSort={setSort}
            showHidden={showHidden}
            setShowHidden={setShowHidden}
            tile={tile}
            setTile={setTile}
            newFolder={ops.newFolder}
            newFile={ops.newFile}
            newSymlink={() => setSymlinkOpen(true)}
            fetchLink={ops.fetchLink}
            uploadFiles={() => fileInput.current?.click()}
            uploadFolder={() => folderInput.current?.click()}
            moreVerbs={verbs.more}
            dropInto={dropInto}
            dropFilesInto={dropFilesInto}
            openInFiles={filesHref ? () => router.push(filesHref) : undefined}
          />
        )}

        {canWrite && (
          <>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => uploadFromInput(e.currentTarget)}
            />
            <input
              ref={folderInput}
              type="file"
              multiple
              hidden
              {...({ webkitdirectory: "" } as Record<string, string>)}
              onChange={(e) => uploadFromInput(e.currentTarget)}
            />
          </>
        )}
        <div className="flex min-h-0 min-w-0 flex-1">
          <PlacesPane columns={columns} pane={pane} pending={scope?.side.pending}>
            {scope ? (
              <SideColumn
                content={scope.side.content}
                opened={() => setPicked({ pane: "folder", dir: path })}
                path={path}
                reveal={revealHere}
              />
            ) : (
              <FilesSidebar
                places={places.data}
                path={path ?? "/"}
                recent={recent}
                canWrite={canWrite}
                onNavigate={pickPlace}
                onBookmarksChange={(next) => void saveBookmarks(next)}
                onDropPaths={(paths, dir, mode) => void ops.movePaths(paths, dir, mode)}
                onDropFiles={(transfer, dir) => void ops.dropFiles(transfer, dir)}
              />
            )}
          </PlacesPane>

          {body ? (
            <div
              className={cn(
                "relative flex min-h-0 min-w-0 flex-1 flex-col",
                single && pane !== "folder" && "hidden",
              )}
            >
              {body}
            </div>
          ) : (
            <FileManagerListing
              shown={!single || pane === "folder"}
              landscape={columns.landscape}
              reducedMotion={reducedMotion}
              path={path}
              listing={listing}
              entries={entries}
              byPath={byPath}
              selected={selected}
              setSelected={setSelected}
              clearSelection={clearSelection}
              activeEntry={activeEntry}
              setActive={setActive}
              view={view}
              tile={tile}
              sortBy={sortBy}
              canWrite={canWrite}
              canDestruct={canDestruct}
              caps={caps}
              clip={clip}
              setClip={setClip}
              dimmed={dimmed}
              dragging={dragging}
              setDragging={setDragging}
              up={up}
              navigate={navigate}
              actionsFor={actionsFor}
              backgroundVerbs={verbs.background}
              entryHandlers={entryHandlers}
              listingElement={listingElement}
              marquee={marquee}
              dropZone={dropZone}
              uploads={uploads}
              openFileInput={openFileInput}
              showShortcuts={() => setShortcutsOpen(true)}
              cutCopy={ops.cutCopy}
              paste={() => ops.paste()}
              bulkDelete={ops.bulkDelete}
              where={root && path ? scopedName(path, root) : path}
              notice={scope?.notice}
              explainError={scope?.explainError}
            />
          )}

          {!body && (
            <FileDetails
              columns={columns}
              pane={pane}
              listing={listingElement}
              active={activeEntry}
            >
              <PreviewPanel
                entry={activeEntry}
                folder={paneFolder(here, root)}
                canWrite={canWrite}
                onColour={(entry, colour) => void setColour(entry, colour)}
                onOpen={(p) => guard.at(p, () => setEditing(p))}
                onView={viewEntry}
                onEditImage={(p) => guard.at(p, () => setEditingImage(p))}
                onNavigate={navigate}
                onOpenPath={openPath}
                className="flex-1"
              />
            </FileDetails>
          )}
        </div>
        {single && (
          <PaneBar
            className="lg:block"
            label={scope ? scope.label : "Files"}
            stops={panes}
            active={pane}
            onPick={(next) => setPicked({ pane: next, dir: path })}
          />
        )}
      </div>
    </FolderColourProvider>
  )

  const sheets = (
    <ManagerSheets
      path={path}
      root={root}
      places={places.data}
      listed={listing.data?.entries}
      canWrite={canWrite}
      viewable={viewable}
      activeEntry={activeEntry}
      quick={{ open: quickOpen, mode: quickMode, setOpen: setQuickOpen }}
      shortcuts={{ open: shortcutsOpen, setOpen: setShortcutsOpen }}
      viewing={{ index: viewing, set: setViewing }}
      editing={{ path: editing, set: setEditing, at: searchLocation, setAt: setSearchLocation }}
      editingImage={{ path: editingImage, set: setEditingImage }}
      perms={{ entry: permsEntry, set: setPermsEntry, focusEntry }}
      symlink={{ open: symlinkOpen, setOpen: setSymlinkOpen }}
      guarded={guard.at}
      navigate={navigate}
      setActive={setActive}
      openPath={openPath}
      undo={undo}
      reload={reload}
    >
      {dialog}
      {promptDialog}
      {conflicts.dialog}
    </ManagerSheets>
  )

  if (scope)
    return <Embedded held={guard.held} entries={viewable} surface={surface} sheets={sheets} />
  return (
    <Page fill="workspace" data-files-workspace className="gap-2">
      {/* A workbench draws no page header, so its name is said, not drawn. */}
      <h1 className="sr-only">Files</h1>
      <AudioQueueHost entries={entries} />
      {surface}
      {sheets}
    </Page>
  )
}

type Toggle = { open: boolean; setOpen: (open: boolean) => void }

/**
 * What opens over the manager: the shortcuts, quick-open, the viewer, the
 * text and image editors, permissions and the symlink dialog, with the
 * confirmations the manager asks for as its children.
 */
/**
 * Embedded, the host page lays out the box: the manager fills it and owns its
 * scrolling, with no page of its own around it. What draws an entry deep
 * inside — a thumbnail, the inspector, a row's download — reads the place from
 * here, and reads no link that leads out.
 */
function Embedded({
  held,
  entries,
  surface,
  sheets,
}: {
  held: HeldPlace | null
  entries: FileEntry[]
  surface: React.ReactNode
  sheets: React.ReactNode
}) {
  return (
    <div data-files-workspace className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <HeldPlaceContext.Provider value={held}>
        <AudioQueueHost entries={entries} />
        {surface}
        {sheets}
      </HeldPlaceContext.Provider>
    </div>
  )
}

function ManagerSheets({
  path,
  root,
  places,
  listed,
  canWrite,
  viewable,
  activeEntry,
  quick,
  shortcuts,
  viewing,
  editing,
  editingImage,
  perms,
  symlink,
  guarded,
  navigate,
  setActive,
  openPath,
  undo,
  reload,
  children,
}: {
  path: string | null
  root: ScopeRoot | null
  places: FilePlaces | undefined
  listed: FileEntry[] | undefined
  canWrite: boolean
  viewable: FileEntry[]
  activeEntry: FileEntry | null
  quick: { open: boolean; mode: FileSearchMode; setOpen: (open: boolean) => void }
  shortcuts: Toggle
  viewing: { index: number | null; set: (index: number | null) => void }
  editing: {
    path: string | null
    set: (path: string | null) => void
    at: { path: string; line?: number } | undefined
    setAt: (at: { path: string; line?: number }) => void
  }
  editingImage: { path: string | null; set: (path: string | null) => void }
  perms: {
    entry: FileEntry | null
    set: (entry: FileEntry | null) => void
    focusEntry: (entry: FileEntry) => void
  }
  symlink: Toggle
  /** Runs an opening unless the path is a link that leads out of the place. */
  guarded: (path: string, go: () => void) => void
  navigate: (path: string) => void
  setActive: (active: ActiveEntry) => void
  openPath: ReturnType<typeof useLinkedFile>
  undo: ReturnType<typeof useFileUndo>
  reload: () => void
  children: ReactNode
}) {
  return (
    <>
      <FilesShortcuts open={shortcuts.open} onOpenChange={shortcuts.setOpen} />
      <QuickOpen
        open={quick.open}
        onOpenChange={quick.setOpen}
        root={path ?? "/"}
        places={places}
        entries={listed}
        initialMode={quick.mode}
        within={root ?? undefined}
        onOpenPath={(p, isDir, line) => {
          // A folder that leads out is stepped back from once listed.
          if (isDir) navigate(p)
          else {
            guarded(p, () => {
              editing.setAt({ path: p, line })
              editing.set(p)
            })
          }
        }}
      />
      <MediaViewer
        items={viewable}
        index={viewing.index}
        canWrite={canWrite}
        onClose={() => viewing.set(null)}
        onIndexChange={(i) => {
          viewing.set(i)
          const entry = viewable[i]
          if (entry) setActive({ dir: path ?? "/", entry })
        }}
        onEditImage={(p) => {
          viewing.set(null)
          editingImage.set(p)
        }}
        onOpenEditor={(p) => {
          viewing.set(null)
          editing.set(p)
        }}
        onOpenPath={openPath}
      />
      <FileEditorSheet
        grouped
        path={editing.path}
        root={path ?? undefined}
        revealLine={editing.at?.path === editing.path ? editing.at.line : undefined}
        onOpenChange={(open) => !open && editing.set(null)}
        onSaved={(saved, identities) => {
          // A save leaves a new file at the name: an undo waiting on the one
          // it replaced follows it.
          undo.saved(saved, identities?.previousIdentity, identities?.identity)
          reload()
        }}
      />
      <ImageEditorSheet
        path={editingImage.path}
        root={path ?? undefined}
        modified={activeEntry?.path === editingImage.path ? activeEntry?.modified : undefined}
        onOpenChange={(open) => !open && editingImage.set(null)}
        onSaved={() => {
          setActive({ dir: path ?? "/", entry: null })
          reload()
        }}
      />
      <PermissionsDialog
        entry={perms.entry}
        focusEntry={perms.focusEntry}
        onOpenChange={(open) => !open && perms.set(null)}
        onDone={reload}
      />
      <SymlinkDialog
        open={symlink.open}
        dir={path ?? "/"}
        onOpenChange={symlink.setOpen}
        onDone={reload}
      />
      {children}
    </>
  )
}

/**
 * The folder the details pane names. Held inside a place, its top is called
 * what the crumbs call it: a volume, not its mountpoint's `_data`, and a
 * mount whose source is a link by its name too when Up lands on the folder
 * the link leads to.
 */
function paneFolder(here: FileEntry | null, root: ScopeRoot | null): FileEntry | null {
  return here && root && isPlaceTop(here.path, root) ? { ...here, name: root.label } : here
}

/** The folder being browsed, as an entry: what the inspector describes while nothing is picked. */
function folderEntry(path: string): FileEntry {
  return {
    name: baseOf(path),
    path,
    isDir: true,
    isSymlink: false,
    size: 0,
    mode: "",
    modeOctal: "",
    modified: "",
    owner: "",
    group: "",
    uid: 0,
    gid: 0,
  }
}

function sortEntries(list: FileEntry[], sort: Sort): FileEntry[] {
  const sorted = [...list]
  const factor = sort.dir === "asc" ? 1 : -1
  sorted.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    let cmp = 0
    switch (sort.key) {
      case "size":
        cmp = a.size - b.size
        break
      case "modified":
        cmp = new Date(a.modified).getTime() - new Date(b.modified).getTime()
        break
      case "owner":
        cmp = `${a.owner}:${a.group}`.localeCompare(`${b.owner}:${b.group}`)
        break
      case "mode":
        cmp = a.modeOctal.localeCompare(b.modeOctal)
        break
      default:
        cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
    }
    return cmp * factor
  })
  return sorted
}

/**
 * Folder colours, with a colour picked here drawn at once rather than after
 * the round trip: the edits are kept against the places they were made over,
 * so the server's answer replaces them the moment it is read back.
 */
function useFolderColours(places: PollState<FilePlaces>) {
  const [colourEdits, setColourEdits] = useState<{
    over?: FilePlaces
    edits: Record<string, string>
    defaultColour?: FolderColour
    reset?: boolean
  }>({ edits: {} })
  const defaultColour =
    (colourEdits.over === places.data && colourEdits.defaultColour) ||
    validFolderColour(places.data?.defaultColour)
  const colours = useMemo(() => {
    const merged = {
      ...(colourEdits.over === places.data && colourEdits.reset
        ? {}
        : (places.data?.colours ?? {})),
    }
    if (colourEdits.over === places.data) {
      for (const [p, colour] of Object.entries(colourEdits.edits)) {
        if (colour) merged[p] = colour
        else delete merged[p]
      }
    }
    return merged
  }, [places.data, colourEdits])

  // Arrowing through a radio group can outrun the first write. Keep the
  // server in pick order and read it back once the last pick has landed.
  const writes = useRef(Promise.resolve())
  const save = async (write: () => Promise<unknown>, failure: string) => {
    const next = writes.current.then(async () => {
      try {
        await write()
      } catch (err) {
        notify.error(failure, err)
      }
    })
    writes.current = next
    await next
    if (writes.current === next) places.refresh()
  }
  const setColour = (target: Pick<FileEntry, "path" | "name">, colour: FolderColour) => {
    // A folder's default is no label at all, so choosing it clears the one it
    // had rather than storing the default against a folder that already uses it.
    const value =
      colour === defaultFolderColour(target.name, target.path, defaultColour) ? "" : colour
    setColourEdits((prev) => ({
      ...(prev.over === places.data ? prev : {}),
      over: places.data,
      edits: { ...(prev.over === places.data ? prev.edits : {}), [target.path]: value },
    }))
    return save(
      () => put("/files/colours", { path: target.path, colour: value }),
      "Could not colour that folder",
    )
  }
  const setDefaultColour = (colour: FolderColour) => {
    setColourEdits({ over: places.data, edits: {}, defaultColour: colour, reset: true })
    return save(() => put("/files/colours/default", { colour }), "Could not colour all folders")
  }
  return { colours, defaultColour, setColour, setDefaultColour }
}
