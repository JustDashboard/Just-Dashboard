"use client"

import { useCallback, useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import {
  ArrowLeftRight,
  CodeWrap,
  FloppyDisk,
  Fullscreen,
  FullscreenClose,
  Location,
  MagnifyingGlass,
  RotateCounterClockwise,
  ShieldOff,
  Sparkles,
  External,
  CornerUpLeft,
  CornerUpRight,
} from "@/components/icons"
import { notify } from "@/lib/toast"
import { ApiError, get, post, put } from "@/lib/api"
import { bytes } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { FileContent } from "@/lib/types"
import { useViewState } from "@/lib/view-state"
import { useAuth } from "@/hooks/use-auth"
import { IconAction } from "@/components/icon-action"
import { CodeEditor, type EditorCommands } from "@/components/code-editor"
import { DiffView } from "@/components/diff-view"
import { unifiedDiff } from "@/lib/diff"
import { isImage, rawUrl } from "@/components/files/media"
import { EditorSurface, useCompactEditor } from "./editor-surface"
import { EditorToolbar } from "./editor-toolbar"
import { ContentConflict } from "./content-conflict"
import { useEditorFollow } from "./editor-follow"
import { FileIcon } from "@/components/file-icon"
import { dropDraft, handoffDraft, peekDraft } from "./editor-handoff"
import { editorHref } from "./search"
import { useConfirm } from "@/components/confirm-dialog"
import { ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectItem } from "@/components/ui/select"

/**
 * The languages the editor will highlight as, for the file whose extension
 * says nothing — a systemd unit written as `web`, a script called `deploy`.
 * The server guesses one; this is how you override it.
 */
const LANGUAGES = [
  "plaintext",
  "shell",
  "ini",
  "yaml",
  "json",
  "markdown",
  "nginx",
  "dockerfile",
  "javascript",
  "typescript",
  "go",
  "python",
  "sql",
  "html",
  "css",
  "xml",
  "toml",
  "rust",
  "ruby",
  "php",
  "java",
  "c",
  "cpp",
  "lua",
  "perl",
  "powershell",
  "diff",
]

/**
 * What a save answers of the file it left and the one it replaced: a save
 * writes a new file over the name, so the Files page's undo follows it from
 * one to the other (`carryIdentity`).
 */
export type SavedIdentity = { identity?: string; previousIdentity?: string }

export function FileEditorSheet({
  path,
  onOpenChange,
  onSaved,
  root,
  revealLine,
  destination,
  onDirtyChange,
  grouped,
}: {
  path: string | null
  onOpenChange: (open: boolean) => void
  onSaved?: (path: string, saved?: SavedIdentity) => void
  root?: string
  revealLine?: number
  destination?: boolean
  onDirtyChange?: (dirty: boolean) => void
  /**
   * Draw the commands as the Files strip draws its own (`editor-toolbar.tsx`):
   * grouped, one row on a phone, the rest in a menu. The Files pages ask for
   * it; an editor opened from another page keeps the row it had.
   */
  grouped?: boolean
}) {
  return (
    <FileEditorPanel
      // Keyed on the path: opening another file must not inherit the previous
      // file's unsaved draft.
      key={path ?? "none"}
      path={path}
      onOpenChange={onOpenChange}
      onSaved={onSaved}
      root={root}
      revealLine={revealLine}
      destination={destination}
      onDirtyChange={onDirtyChange}
      grouped={grouped}
    />
  )
}

function FileEditorPanel({
  path,
  onOpenChange,
  onSaved,
  root,
  revealLine,
  destination,
  onDirtyChange,
  grouped,
}: {
  path: string | null
  onOpenChange: (open: boolean) => void
  onSaved?: (path: string, saved?: SavedIdentity) => void
  root?: string
  revealLine?: number
  destination?: boolean
  onDirtyChange?: (dirty: boolean) => void
  grouped?: boolean
}) {
  const { can } = useAuth()
  const router = useRouter()
  // Read here and forgotten once this editor is on the page: a first render
  // React throws away must not have used the draft up (see image-editor.tsx).
  const [handoff] = useState(() => (path && destination ? peekDraft(path) : undefined))
  useEffect(() => {
    if (path && destination) dropDraft(path)
  }, [path, destination])
  const [commands, setCommands] = useState<EditorCommands>()
  const [indent, setIndent] = useViewState("files.editor.indent", "2")
  const { confirm, dialog } = useConfirm()
  const [file, setFile] = useState<FileContent | undefined>(handoff?.original)
  const [draft, setDraft] = useState(handoff?.content ?? "")
  const [error, setError] = useState<Error>()
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [mode, setMode] = useState("")
  const [language, setLanguage] = useState<string>()
  const [cursor, setCursor] = useState({ line: 1, column: 1, selected: 0 })
  const [format, setFormat] = useState<(() => void) | null>(null)
  // Reviewing compares with the version opened or explicitly refreshed after
  // a conflict. Saving still checks that revision against disk. This
  // is the last look before Save on a file that keeps a server up, and it is
  // not remembered: it is a question about this edit, not about the editor.
  const [reviewing, setReviewing] = useState(false)

  // How the editor is set up is furniture — it belongs to the person, not to
  // the file — so it is remembered across files and across visits.
  const [wrap, setWrap] = useViewState("files.editor.wrap", false)
  const [minimap, setMinimap] = useViewState("files.editor.minimap", false)
  const [fontSize, setFontSize] = useViewState("files.editor.fontSize", 13)
  const [fullscreen, setFullscreen] = useViewState("files.editor.fullscreen", false)

  const load = useCallback(
    (signal?: AbortSignal) => {
      if (!path) return
      get<FileContent>("/files/read", { path }, signal)
        .then((f) => {
          if (signal?.aborted) return
          setFile(handoff?.original ?? f)
          if (handoff?.original && handoff.original.revision !== f.revision) setConflict(true)
          setDraft(handoff?.content ?? f.content)
          setMode(f.modeOctal)
          setLanguage(handoff?.language ?? (nameLanguage(path) || f.language))
        })
        .catch((err) => !signal?.aborted && setError(err))
    },
    [handoff, path],
  )

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal)
    return () => controller.abort()
  }, [load])
  useEditorFollow({
    path,
    file,
    draft,
    saving,
    onReload: (disk) => {
      setFile(disk)
      setDraft(disk.content)
      setMode(disk.modeOctal)
    },
    onConflict: () => setConflict(true),
  })

  const dirty = file !== undefined && draft !== file.content
  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
  const canEdit = can("file.write")
  const name = path?.split("/").pop() ?? "file"
  const review = reviewing && file ? unifiedDiff(file.content, draft, name) : undefined
  const reviewingSheet = !destination && reviewing && file && !file.binary

  const save = useCallback(
    async (target?: string) => {
      if (!path || saving || !file || file.binary || !canEdit) return
      const destination = target ?? path
      setSaving(true)
      try {
        const result = await put<{ revision?: string } & SavedIdentity>("/files/write", {
          path: destination,
          content: draft,
          expectedRevision: destination === path ? file.revision : "",
        })
        notify.success("Saved", { description: destination })
        if (destination === path) {
          setFile((f) => (f ? { ...f, content: draft, revision: result.revision } : f))
          setConflict(false)
          // The review is the last look before Save. Its button is drawn
          // whether or not there is anything to review, so once the look is
          // over the editor comes back rather than "No changes".
          if (grouped) setReviewing(false)
        }
        onSaved?.(destination, {
          identity: result.identity,
          previousIdentity: result.previousIdentity,
        })
      } catch (err) {
        if (err instanceof ApiError && err.code === "content_conflict" && destination === path)
          setConflict(true)
        else notify.error("Could not save", err)
      } finally {
        setSaving(false)
      }
    },
    [canEdit, draft, file, grouped, onSaved, path, saving],
  )

  const applyMode = async () => {
    if (!path) return
    try {
      await post("/files/chmod", { path, mode })
      notify.success(`Mode set to ${mode}`)
      setFile((f) => (f ? { ...f, modeOctal: mode } : f))
      onSaved?.(path)
    } catch (err) {
      notify.error("Could not change mode", err)
    }
  }

  const revert = () =>
    confirm({
      title: "Discard your changes",
      description: <p>The editor goes back to what is on disk. Nothing is written.</p>,
      confirmLabel: "Discard",
      sendsNothing: true,
      action: async () => {
        setError(undefined)
        setFile(undefined)
        if (path)
          get<FileContent>("/files/read", { path })
            .then((f) => {
              setFile(f)
              setConflict(false)
              setDraft(f.content)
              setMode(f.modeOctal)
            })
            .catch(setError)
      },
    })

  const caret =
    `Ln ${cursor.line}, Col ${cursor.column}` +
    (cursor.selected > 0 ? ` · ${cursor.selected} selected` : "") +
    ` · ${bytes(new TextEncoder().encode(draft).length)}`

  const openFull = () => {
    if (!path) return
    handoffDraft(path, draft, language, file)
    router.push(editorHref(path, root, revealLine))
  }

  // The grouped row is drawn while the file is still being read, with what
  // needs the file or the editor disabled, so the code arrives under it
  // rather than pushing a row in above itself. A file that could not be
  // read, or that is not text, has no commands to offer.
  const toolbar =
    grouped && !error && !file?.binary && !(path && !file && isImage(path)) ? (
      <EditorToolbar
        loading={!file}
        language={language}
        languages={LANGUAGES}
        onLanguage={setLanguage}
        commands={commands}
        canEdit={canEdit}
        dirty={dirty}
        wrap={wrap}
        onWrap={setWrap}
        minimap={minimap}
        onMinimap={setMinimap}
        fontSize={fontSize}
        onFontSize={setFontSize}
        indent={indent}
        onIndent={setIndent}
        onFormat={() => format?.()}
        reviewing={reviewing}
        onReview={setReviewing}
        onRevert={revert}
        fullscreen={destination ? undefined : fullscreen}
        onFullscreen={destination ? undefined : setFullscreen}
        onOpenFull={destination ? undefined : openFull}
      />
    ) : undefined

  // Closing with unsaved work asks first. Every other way out of this panel —
  // Escape, the overlay, the X — comes through here, so one guard covers them
  // all rather than one per affordance.
  const requestClose = (open: boolean) => {
    if (open || !dirty) return onOpenChange(open)
    confirm({
      title: "Close without saving?",
      description: (
        <p>
          <b>{path?.split("/").pop()}</b> has changes that have not been written to disk.
        </p>
      ),
      confirmLabel: "Close and lose them",
      sendsNothing: true,
      action: async () => onOpenChange(false),
    })
  }

  return (
    <EditorSurface
      destination={destination}
      open={path !== null}
      onOpenChange={requestClose}
      onBack={reviewingSheet ? () => !saving && setReviewing(false) : undefined}
      backLabel={reviewingSheet ? "Back to editing" : undefined}
      size="xl"
      // The whole window, for the file that is the afternoon's work: a
      // sheet that leaves a strip of the listing showing is right for a
      // glance at a config and wrong for editing one.
      className={cn(fullscreen && "sm:max-w-none")}
      title={
        <>
          {path && (
            <FileIcon
              entry={{ name, path, isDir: false, isSymlink: false }}
              className="size-5 shrink-0"
            />
          )}
          {path?.split("/").pop() ?? "File"}
          {dirty && <Tag tone="warning">unsaved</Tag>}
        </>
      }
      description={path ?? undefined}
      bodyClassName="flex min-h-0 flex-1 flex-col"
      actions={
        toolbar ??
        (file && !file.binary && (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            <Select
              value={language}
              onValueChange={setLanguage}
              size="sm"
              aria-label="File language"
              className="w-32 text-body"
              contentClassName="[--menu-limit:--spacing(72)]"
            >
              {LANGUAGES.map((lang) => (
                <SelectItem key={lang} value={lang} className="text-xs">
                  {lang}
                </SelectItem>
              ))}
            </Select>
            <Button
              size="sm"
              variant="ghost"
              disabled={!commands}
              onClick={() => commands?.run("actions.find")}
            >
              <MagnifyingGlass className="size-3.5" />
              Find
            </Button>
            {canEdit && (
              <Button
                size="sm"
                variant="ghost"
                disabled={!commands}
                onClick={() => commands?.run("editor.action.startFindReplaceAction")}
              >
                Replace
              </Button>
            )}
            <Toggle label="Undo" disabled={!commands || !canEdit} onClick={() => commands?.undo()}>
              <CornerUpLeft className="size-3.5" />
            </Toggle>
            <Toggle label="Redo" disabled={!commands || !canEdit} onClick={() => commands?.redo()}>
              <CornerUpRight className="size-3.5" />
            </Toggle>
            <Toggle label="Wrap long lines" active={wrap} onClick={() => setWrap((v) => !v)}>
              <CodeWrap className="size-3.5" />
            </Toggle>
            <Toggle label="Minimap" active={minimap} onClick={() => setMinimap((v) => !v)}>
              <Location className="size-3.5" />
            </Toggle>
            {/* Two glyphs that differ only in size read as one button drawn
                twice, so each says which way it goes. */}
            <Toggle label="Smaller text" onClick={() => setFontSize((v) => Math.max(10, v - 1))}>
              <span className="text-hint leading-none font-semibold">A−</span>
            </Toggle>
            <Toggle label="Larger text" onClick={() => setFontSize((v) => Math.min(22, v + 1))}>
              <span className="text-body leading-none font-semibold">A+</span>
            </Toggle>
            {canEdit && (
              <Toggle label="Format this document" disabled={!commands} onClick={() => format?.()}>
                <Sparkles className="size-3.5" />
              </Toggle>
            )}
            {canEdit && dirty && (
              <Toggle label="Discard changes and reload from disk" onClick={revert}>
                <RotateCounterClockwise className="size-3.5" />
              </Toggle>
            )}
            {dirty && (
              <Toggle
                label={reviewing ? "Back to editing" : "Review the changes before saving"}
                active={reviewing}
                className={reviewingSheet ? "phone-screen:hidden" : undefined}
                onClick={() => setReviewing((v) => !v)}
              >
                <ArrowLeftRight className="size-3.5" />
              </Toggle>
            )}
            {!destination && (
              <Toggle
                label={fullscreen ? "Leave full screen" : "Full screen"}
                active={fullscreen}
                onClick={() => setFullscreen((v) => !v)}
              >
                {fullscreen ? (
                  <FullscreenClose className="size-3.5" />
                ) : (
                  <Fullscreen className="size-3.5" />
                )}
              </Toggle>
            )}
            <Select
              value={indent}
              onValueChange={setIndent}
              size="sm"
              aria-label="Indentation"
              className="w-24 text-body"
            >
              {["2", "4", "8"].map((size) => (
                <SelectItem key={size} value={size}>
                  {size} spaces
                </SelectItem>
              ))}
            </Select>
            <Button
              size="sm"
              variant="ghost"
              disabled={!commands}
              onClick={() => commands?.run("editor.action.quickCommand")}
            >
              Commands
            </Button>
            {!destination && (
              <Button size="sm" variant="outline" className="ml-auto" onClick={openFull}>
                <External className="size-3.5" />
                Open full editor
              </Button>
            )}
          </div>
        ))
      }
      footer={
        file && (can("system.admin") || (canEdit && !file.binary) || !destination) ? (
          <>
            {/* chmod is a system.admin route, so the mode control only appears
                for an admin — showing it to a file.write user guaranteed a 403. */}
            {can("system.admin") && (
              <FileMode saved={file.modeOctal} mode={mode} onMode={setMode} onApply={applyMode} />
            )}
            <span className="flex-1" />
            {!destination && !file.binary && (
              <span
                className={cn("numeric text-xs text-muted-foreground", grouped && "max-lg:hidden")}
              >
                {caret}
              </span>
            )}
            {canEdit && !file.binary && (
              <>
                <SaveAsButton
                  path={path ?? ""}
                  disabled={saving}
                  onSave={(target) => void save(target)}
                />
                <Button
                  size="sm"
                  onClick={() => void save()}
                  disabled={!dirty || saving}
                  pending={saving}
                >
                  <FloppyDisk className="size-4 @max-xs/editor:hidden" />
                  Save
                </Button>
              </>
            )}
          </>
        ) : undefined
      }
    >
      <EditorStatus
        sheetPath={destination ? null : path}
        caret={file && !file.binary && (destination || grouped) ? caret : undefined}
        loaded={!!file}
        dirty={dirty}
        canEdit={canEdit}
      />
      {conflict && (
        <ContentConflict
          busy={saving}
          onReload={revert}
          onReview={async () => {
            if (!path) return
            try {
              const current = await get<FileContent>("/files/read", { path })
              if (current.binary)
                throw new Error(
                  "The file is now binary. Reload it or save your draft to another path.",
                )
              setFile(current)
              setReviewing(true)
              setConflict(false)
            } catch (err) {
              notify.error("Could not read the current file", err)
            }
          }}
        />
      )}
      {error && <ErrorState error={error} className="m-4" />}
      {!file && !error && <LoadingRows className="p-4" />}

      {file?.binary && <BinaryFile path={path} size={file.size} />}

      {file && !file.binary && reviewing && <DraftReview review={review} />}

      {file && !file.binary && !reviewing && (
        // A file is read on an opaque ground, as its diff is: a sheet is glass, and
        // the editor paints nothing of its own.
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col pointer-coarse:min-h-16",
            !destination && "bg-surface-sunken",
          )}
        >
          <CodeEditor
            filePath={path ?? undefined}
            tabSize={Number(indent)}
            revealLine={revealLine}
            onReady={setCommands}
            className="flex-1"
            value={draft}
            onChange={setDraft}
            language={language ?? file.language}
            readOnly={!canEdit}
            wordWrap={wrap}
            minimap={minimap}
            fontSize={fontSize}
            onSave={() => dirty && void save()}
            onCursorChange={setCursor}
            onFormat={(fn) => setFormat(() => fn)}
          />
        </div>
      )}
      {dialog}
    </EditorSurface>
  )
}

/**
 * An image is shown rather than refused. It comes from the raw route, which
 * serves it with a content type the browser will draw: the download route's
 * octet-stream is refused by nosniff.
 */
function BinaryFile({ path, size }: { path: string | null; size: number }) {
  if (path && isImage(path))
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto checkerboard p-4">
        {/* eslint-disable-next-line @next/next/no-img-element -- a file's bytes from the dashboard's API, behind the session: nothing for next/image */}
        <img
          src={rawUrl(path)}
          alt={path}
          className="max-h-full max-w-full rounded-md object-contain"
        />
      </div>
    )
  return (
    <Notice className="m-4" tone="warning" title="Binary file" icon={ShieldOff}>
      This looks like a binary file ({bytes(size)}); it is not shown in the editor. Use Download to
      open it locally.
    </Notice>
  )
}

/** What the draft changes, before it is saved. */
function DraftReview({ review }: { review: ReturnType<typeof unifiedDiff> | undefined }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {review === null ? (
        <Notice className="m-4" title="Too many changes to summarise">
          The draft differs from the opened version in more places than can be aligned here. Save
          writes the whole draft; Discard goes back to the disk.
        </Notice>
      ) : review === "" ? (
        <Notice className="m-4" title="No changes">
          The draft is identical to the opened version.
        </Notice>
      ) : (
        <DiffView body={review ?? ""} singleFile className="min-h-0 flex-1" />
      )}
    </div>
  )
}

// Keep the permission and copy fields out of the touch editor's one row of
// commands. A draft mode in the popover is not the mode on disk.
function FileMode({
  saved,
  mode,
  onMode,
  onApply,
}: {
  saved: string
  mode: string
  onMode: (mode: string) => void
  onApply: () => void
}) {
  const touch = useCompactEditor()
  const controls = (
    <>
      <Label htmlFor="file-mode" className="text-xs text-muted-foreground">
        Mode
      </Label>
      <Input
        id="file-mode"
        value={mode}
        onChange={(e) => onMode(e.target.value)}
        className="h-8 w-20 font-id text-xs"
      />
      <Button size="sm" variant="outline" onClick={onApply} disabled={mode === saved}>
        Apply
      </Button>
    </>
  )
  if (!touch) return controls
  return (
    <Popover phoneTitle="File mode">
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline">
          Mode <span className="font-id @max-xs/editor:sr-only">{saved}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="File mode"
        className="flex w-fit flex-wrap items-center gap-2"
      >
        {controls}
      </PopoverContent>
    </Popover>
  )
}

/** The workbench names the path in its header. A quick edit only has the sheet. */
function EditorStatus({
  sheetPath,
  caret,
  loaded,
  dirty,
  canEdit,
}: {
  sheetPath: string | null
  caret?: string
  loaded: boolean
  dirty: boolean
  canEdit: boolean
}) {
  return (
    <div
      className={cn(
        "flex min-h-7 shrink-0 items-center gap-3 py-1.5 text-hint text-muted-foreground @max-xs/editor:flex-wrap @max-xs/editor:gap-y-0",
        // On the edge its own head stands on: a sheet's, or a pane's.
        sheetPath ? "px-4" : "px-3",
      )}
    >
      {sheetPath && (
        <span className="min-w-0 truncate font-id" title={sheetPath}>
          {sheetPath}
        </span>
      )}
      {caret && (
        // The path gives way first: the head has the file's name, and a caret
        // cut short says nothing.
        <span
          className={cn(
            "numeric",
            sheetPath ? "shrink-0 lg:hidden @max-xs/editor:shrink" : "truncate",
          )}
          title={caret}
        >
          {caret}
        </span>
      )}
      <span role="status" className={cn("ml-auto shrink-0", dirty && "text-warning")}>
        {loaded && (dirty ? "Unsaved changes" : canEdit ? "Saved to disk" : "Read only")}
      </span>
    </div>
  )
}

function nameLanguage(path: string) {
  const name = path.split("/").pop()?.toLowerCase() ?? ""
  if (name === "bun.lock" || name === "composer.lock") return "json"
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return "dockerfile"
  if (name === ".env" || name.startsWith(".env.")) return "ini"
  const extension = name.split(".").pop() ?? ""
  return (
    { tsx: "typescript", jsx: "javascript", mdx: "markdown", yml: "yaml" } as Record<string, string>
  )[extension]
}

function Toggle({
  label,
  className,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string
  className?: string
  active?: boolean
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <IconAction
      label={label}
      aria-pressed={active}
      className={cn(!active && "text-muted-foreground", className)}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </IconAction>
  )
}

/**
 * Save under another name, in the same folder.
 *
 * It is the cheapest possible backup before editing something that keeps a
 * server up, and it is why the pattern `cp nginx.conf nginx.conf.bak` exists
 * at all — done here it needs neither a shell nor a second trip through the
 * file list.
 */
function SaveAsButton({
  path,
  disabled,
  onSave,
}: {
  path: string
  disabled?: boolean
  onSave: (target: string) => void
}) {
  const [name, setName] = useState("")
  const [open, setOpen] = useState(false)
  const touch = useCompactEditor()
  const dir = path.slice(0, path.lastIndexOf("/")) || "/"
  const base = path.split("/").pop() ?? ""

  const changeOpen = (next: boolean) => {
    if (next) setName(`${base}.bak`)
    setOpen(next)
  }
  const trigger = (
    <Button
      size="sm"
      variant="outline"
      disabled={disabled}
      onClick={touch ? undefined : () => changeOpen(true)}
    >
      Save as
    </Button>
  )
  const target = `${dir}/${name}`.replace(/\/{2,}/g, "/")
  const fields = (
    <span className={cn("flex min-w-0 items-center gap-1.5", touch && "flex-wrap")}>
      <Input
        autoFocus
        aria-label="New file name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false)
          if (e.key === "Enter" && name.trim() && !name.includes("/")) {
            onSave(target)
            setOpen(false)
          }
        }}
        className="h-8 w-48 font-id text-xs"
      />
      <Button
        size="sm"
        variant="outline"
        disabled={!name.trim() || name.includes("/")}
        onClick={() => {
          onSave(target)
          setOpen(false)
        }}
      >
        Write
      </Button>
    </span>
  )
  if (!touch) return open ? fields : trigger
  return (
    <Popover phoneTitle="Save as" open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="end" aria-label="Save as" className="w-fit">
        {fields}
      </PopoverContent>
    </Popover>
  )
}
