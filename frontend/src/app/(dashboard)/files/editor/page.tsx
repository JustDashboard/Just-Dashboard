"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import {
  ArrowLeftRight,
  ChevronDown,
  ClockRewind,
  FolderOpen,
  MagnifyingGlass,
  Pencil,
  SidebarLeftClose,
  SidebarLeftOpen,
} from "@/components/icons"
import { Page } from "@/components/page"
import { CopyValue } from "@/components/copy"
import { WorkbenchHeader } from "@/components/workbench-header"
import { FileIcon } from "@/components/file-icon"
import { PaneBar, paneShown, type PaneStop } from "@/components/phone-panes"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { IconAction } from "@/components/icon-action"
import { FileTree } from "@/components/files/file-tree"
import { FileEditorSheet } from "@/components/files/file-editor"
import { ImageEditor } from "@/components/files/image-editor"
import { QuickOpen, type FileSearchMode } from "@/components/files/quick-open"
import { cleanPath, isImage, parentOf } from "@/components/files/media"
import { editorHref } from "@/components/files/search"
import { VersionHistory, type HistoryAgainst } from "@/components/files/version-history"
import { editorKey, editorSearch, historySearch, sameEditorFile } from "@/components/files/versions"
import { useAuth } from "@/hooks/use-auth"
import { CONFIRMED_TRAVERSAL, holdTraversal, isOverlayBack } from "@/hooks/use-phone-overlay"
import { useViewState } from "@/lib/view-state"
import { watchWorkspaceViewport } from "@/lib/workspace-viewport"
import { guardLinks } from "@/lib/link-guard"
import { useConfirm } from "@/components/confirm-dialog"
import { EmptyState } from "@/components/state"
import { cn } from "@/lib/utils"

type EditorPane = "tree" | "editor" | "versions" | "compare"

const PANES: PaneStop<EditorPane>[] = [
  { key: "tree", label: "Files", icon: <FolderOpen /> },
  { key: "editor", label: "Editor", icon: <Pencil /> },
]

// The history's two panes take the editor's place on the bar while it is open.
const HISTORY_PANES: PaneStop<EditorPane>[] = [
  { key: "tree", label: "Files", icon: <FolderOpen /> },
  { key: "versions", label: "Versions", icon: <ClockRewind /> },
  { key: "compare", label: "Compare", icon: <ArrowLeftRight /> },
]

function fitEditor(frame: HTMLDivElement | null) {
  if (!frame) return
  return watchWorkspaceViewport(frame, ({ above, below, height, zoomed }) => {
    // Two navigation strips, commands and a few lines need about 300px.
    // Change layout with the keyboard, never on blur as a finger lands on Save.
    frame.toggleAttribute(
      "data-typing",
      !zoomed &&
        height < 300 &&
        (above > 0 ||
          below > 0 ||
          !!frame.querySelector(".monaco-host:focus-within, input:focus, textarea:focus")),
    )
  })
}

/** Reading register: a scrolling tree and editor are working panes; counts live in their status strips. */
export default function FileEditorPage() {
  const params = useSearchParams()
  const router = useRouter()
  const { can } = useAuth()
  const { confirm, dialog } = useConfirm()
  const path = params.get("path")
  const requestedRoot = cleanPath(params.get("root") || (path ? parentOf(path) : "/"))
  const root =
    path && requestedRoot !== "/" && !path.startsWith(requestedRoot + "/")
      ? parentOf(path)
      : requestedRoot
  const line = Number(params.get("line")) || undefined
  // The history is a view of this page, in the address with its pick.
  const history = params.get("view") === "history"
  const version = params.get("version")
  const against: HistoryAgainst = params.get("against") === "previous" ? "previous" : "current"
  const name = path?.split("/").pop() || "File"
  const [sidebar, setSidebar] = useViewState("files.fullEditor.sidebar", true)
  // Which pane a phone shows. Both stay mounted while the other is looked
  // at: the editor that is out of sight still holds its unsaved draft.
  const [pane, setPane] = useState<EditorPane>(() => (version ? "compare" : "editor"))
  const shown: EditorPane = history
    ? pane === "tree" || pane === "compare"
      ? pane
      : "versions"
    : pane === "tree"
      ? "tree"
      : "editor"
  // Moves when a restored version should be read again by an editor that
  // holds no draft; one that does keeps it, and its next save asks first.
  const [reread, setReread] = useState(0)
  const [find, setFind] = useState(false)
  const [searchMode, setSearchMode] = useState<FileSearchMode>("names")
  const [refresh, setRefresh] = useState(0)
  const dirty = useRef(false)
  // The same, drawn: the strip says a file is unsaved, which the guards
  // read from the ref without waiting for a render.
  const [unsaved, setUnsaved] = useState(false)
  const setDirty = useCallback((value: boolean) => {
    dirty.current = value
    setUnsaved(value)
  }, [])
  const requestNavigate = useCallback(
    (href: string) => {
      if (new URL(href, window.location.href).href === window.location.href) return
      const navigate = () => {
        dirty.current = false
        setUnsaved(false)
        router.push(href)
      }
      if (!dirty.current) return navigate()
      confirm({
        title: "Leave without saving?",
        description: <p>The current file has changes that have not been written to disk.</p>,
        confirmLabel: "Discard and leave",
        action: async () => navigate(),
      })
    },
    [confirm, router],
  )

  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return
      if (event.key.toLowerCase() === "p" || (event.shiftKey && event.key.toLowerCase() === "f")) {
        event.preventDefault()
        event.stopPropagation()
        setSearchMode(event.shiftKey ? "content" : "names")
        setFind(true)
      }
    }
    window.addEventListener("keydown", keyboard, true)
    return () => window.removeEventListener("keydown", keyboard, true)
  }, [])

  useEffect(() => {
    const navigation = (
      window as Window & {
        navigation?: EventTarget & {
          traverseTo(key: string, options: { info: symbol }): { committed: Promise<unknown> }
        }
      }
    ).navigation
    const traverse = (event: Event) => {
      const move = event as Event & {
        navigationType: string
        destination: { key: string; url: string }
        info?: unknown
      }
      if (move.defaultPrevented || !move.cancelable || move.navigationType !== "traverse") return
      if (move.info === CONFIRMED_TRAVERSAL || isOverlayBack(move)) return
      if (!dirty.current || sameEditorFile(move.destination.url, window.location.href)) return
      holdTraversal(move)
      const key = move.destination.key
      confirm({
        title: "Leave without saving?",
        description: <p>The current file has changes that have not been written to disk.</p>,
        confirmLabel: "Discard and leave",
        action: async () => {
          dirty.current = false
          try {
            await navigation?.traverseTo(key, { info: CONFIRMED_TRAVERSAL }).committed
          } catch (error) {
            dirty.current = true
            throw error
          }
        },
      })
    }
    const unload = (event: BeforeUnloadEvent) => {
      if (!dirty.current) return
      event.preventDefault()
      event.returnValue = ""
    }
    const unguard = guardLinks(
      (to) => dirty.current && !sameEditorFile(to.href, window.location.href),
      requestNavigate,
    )
    window.addEventListener("beforeunload", unload)
    navigation?.addEventListener("navigate", traverse)
    return () => {
      window.removeEventListener("beforeunload", unload)
      navigation?.removeEventListener("navigate", traverse)
      unguard()
    }
  }, [confirm, requestNavigate])

  if (!path)
    return (
      <Page>
        <EmptyState
          title="Choose a file to edit"
          action={<Button onClick={() => router.push("/files")}>Browse files</Button>}
        />
      </Page>
    )

  return (
    <Page fill="workspace" className="gap-2">
      {/* One surface held to the sheet, because both the tree and the editor
          own their scrolling; the sheet is its frame. Below `lg` it shows one
          of the two, picked on the bar at its foot: beside each other on a
          phone the tree was a drawer over the code, opened from a glyph in the
          strip. */}
      <div
        ref={fitEditor}
        className={cn(
          "@container/editor flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card",
          shown === "editor" && "group/editor",
        )}
      >
        <WorkbenchHeader
          className="group-data-[typing]/editor:hidden"
          back={{
            label: "Back to Files",
            hint: "Back to the folder",
            onClick: () => requestNavigate("/files?path=" + encodeURIComponent(parentOf(path))),
          }}
          heading={name}
          mark={
            <FileIcon
              entry={{ name, path, isDir: false, isSymlink: false }}
              className="size-5 shrink-0"
            />
          }
          name={
            <Popover key={path}>
              <PopoverTrigger
                className="flex min-h-11 min-w-0 items-center gap-1.5 rounded-md text-left focus-ring hover:bg-accent"
                title={path}
              >
                <span className="min-w-0">
                  <span className="block truncate">{name}</span>
                  <span className="block truncate font-mono text-micro font-normal text-muted-foreground">
                    {parentOf(path)}
                  </span>
                </span>
                <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
                <span className="sr-only">Show full path</span>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                aria-label="File path"
                className="max-h-64 overflow-auto"
                onOpenAutoFocus={(event) => {
                  // The path is the subject. Starting on Copy opens its tooltip
                  // over the path and makes Escape close only the tooltip.
                  if (event.target instanceof HTMLElement) {
                    event.preventDefault()
                    event.target.focus({ preventScroll: true })
                  }
                }}
              >
                <CopyValue value={path} label="Copy path" wrap="anywhere" />
              </PopoverContent>
            </Popover>
          }
          state={
            unsaved &&
            shown !== "editor" && (
              <span className={cn("text-hint text-warning", !history && "lg:@4xl/editor:hidden")}>
                Unsaved changes
              </span>
            )
          }
          command={
            <>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                aria-label="History"
                aria-pressed={history}
                onClick={() => {
                  // In and out of the history is not leaving: the draft stays.
                  setPane(history ? "editor" : "versions")
                  router.push(
                    history ? editorSearch(params) : historySearch(params, version, against),
                    { scroll: false },
                  )
                }}
              >
                <ClockRewind className="size-4" />
                <span className="max-sm:hidden">History</span>
              </Button>
              <IconAction
                label={sidebar ? "Hide file tree" : "Show file tree"}
                className="hidden size-8 lg:@4xl/editor:inline-flex"
                aria-pressed={sidebar}
                onClick={() => setSidebar(!sidebar)}
              >
                {sidebar ? <SidebarLeftClose /> : <SidebarLeftOpen />}
              </IconAction>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                aria-label="Find file"
                onClick={() => {
                  setSearchMode("names")
                  setFind(true)
                }}
              >
                <MagnifyingGlass className="size-4" />
                <span className="max-sm:hidden">Find file</span>
              </Button>
            </>
          }
        />
        <div className="flex min-h-0 min-w-0 flex-1">
          {/* Hidden at a desk is a desk's choice: the bar reaches the tree
              whether or not the column was put away. */}
          {(sidebar || shown === "tree") && (
            <aside
              aria-label="File explorer"
              className={cn(
                "flex min-h-0 min-w-0 flex-1 flex-col border-hairline lg:@4xl/editor:w-64 lg:@4xl/editor:flex-none lg:@4xl/editor:border-r",
                !sidebar && "lg:@4xl/editor:hidden",
                paneShown(shown === "tree", "editor"),
              )}
            >
              <FileTree
                key={root}
                root={root}
                statusMap={{}}
                activeFile={path}
                canWrite={can("file.write")}
                canDelete={can("destructive")}
                onOpenFile={(next) => {
                  // Choosing a file is asking to see it, the open one included.
                  setPane("editor")
                  if (next !== path) requestNavigate(editorHref(next, root))
                  else if (history) router.push(editorSearch(params), { scroll: false })
                }}
                onConfirm={(request) =>
                  confirm({
                    title: request.title,
                    description: request.body,
                    confirmLabel: request.confirmLabel,
                    action: async () => {
                      await request.run()
                    },
                  })
                }
                onChanged={() => setRefresh((v) => v + 1)}
                refreshTick={refresh}
                openInFiles={requestNavigate}
              />
            </aside>
          )}
          <div
            className={cn(
              "flex min-h-0 min-w-0 flex-1",
              paneShown(shown === "editor", "editor"),
              // Out of sight while the history is open, and still mounted:
              // the draft in it survives the look.
              history && "hidden",
            )}
          >
            {isImage(path) && can("file.write") ? (
              <ImageEditor
                key={`${editorKey(params)}#${reread}`}
                path={path}
                root={root}
                destination
                onDirtyChange={setDirty}
                onClose={() => undefined}
                onSaved={() => {
                  setRefresh((v) => v + 1)
                }}
              />
            ) : (
              <FileEditorSheet
                key={`${editorKey(params)}#${reread}`}
                grouped
                path={path}
                root={root}
                destination
                revealLine={line}
                onDirtyChange={setDirty}
                onOpenChange={() => undefined}
                onSaved={() => setRefresh((v) => v + 1)}
              />
            )}
          </div>
          {history && (
            <VersionHistory
              path={path}
              versionId={version}
              against={against}
              pane={shown === "compare" ? "compare" : "versions"}
              hrefFor={(id) => historySearch(params, id, against)}
              onPick={(id) => router.replace(historySearch(params, id, against), { scroll: false })}
              onAgainst={(next) =>
                router.replace(historySearch(params, version, next), { scroll: false })
              }
              onPane={setPane}
              onRestored={() => {
                if (!dirty.current) setReread((v) => v + 1)
                setRefresh((v) => v + 1)
              }}
              refreshTick={refresh}
            />
          )}
        </div>
        <PaneBar
          until="editor"
          label="File editor"
          className="group-data-[typing]/editor:hidden"
          stops={history ? HISTORY_PANES : PANES}
          active={shown}
          onPick={setPane}
        />
      </div>
      <QuickOpen
        open={find}
        onOpenChange={setFind}
        root={root}
        initialMode={searchMode}
        onOpenPath={(next, isDir, matchLine) =>
          requestNavigate(
            isDir ? "/files?path=" + encodeURIComponent(next) : editorHref(next, root, matchLine),
          )
        }
      />
      {dialog}
    </Page>
  )
}
