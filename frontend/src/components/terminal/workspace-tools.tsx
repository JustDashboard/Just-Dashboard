"use client"

import { useEffect, useMemo, useState } from "react"
import { Cross, FloppyDisk, FolderOpen, GitMerge } from "@/components/icons"
import { notify } from "@/lib/toast"
import { get, put } from "@/lib/api"
import { bytes } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { FileContent, GitDetect, GitFileChange, GitStatus } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { CodeEditor } from "@/components/code-editor"
import { useStackOccupant } from "@/components/dock"
import { IconAction } from "@/components/icon-action"
import { EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { FileTree, type ConfirmRequest } from "@/components/files/file-tree"
import { DiffView } from "@/components/diff-view"
import { GitTools } from "@/components/terminal/git-tools"
import { ViewControl } from "@/components/tabs"
import { ChipCount } from "@/components/chips"
import { Pane, PaneHeader } from "@/components/panel"

type Overlay = { kind: "file"; path: string } | null

/** The column's two halves. */
export type ToolsTab = "files" | "git"

/**
 * The Files + Git companion for the terminal.
 *
 * It owns the git detection and status polls once for both tabs — the tree
 * borrows the status to badge changed files, and the git tab reads it as the
 * list of what changed — and it owns every surface that would otherwise be a
 * portalled dialog: the file viewer/editor and the confirm. They are drawn
 * *inside* this panel so the whole thing keeps working when the workspace is
 * in the browser's real fullscreen, where a portal to document.body renders
 * outside the fullscreen element and vanishes.
 *
 * The second tab is the repository the shell is in: its diff first, then the
 * two moves made from a shell's directory — switching branch and checking out
 * a pull request to try it. Staging, committing and the rest stay on the Git
 * page, one click away from the tab's own link.
 *
 * Which half is open is the page's to keep: on a phone the bar at the foot
 * picks it, and the column's own strip is not drawn.
 */
export function WorkspaceTools({
  dir,
  tab,
  onTab,
  onChangedCount,
  onOpenInFiles,
}: {
  dir?: string
  tab: ToolsTab
  onTab?: (tab: ToolsTab) => void
  /** How many files git says have changed, for whoever counts them outside the column. */
  onChangedCount?: (count: number) => void
  onOpenInFiles: (path: string) => void
}) {
  const { can } = useAuth()
  const [overlay, setOverlay] = useState<Overlay>(null)
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null)

  /**
   * Switching tab puts the open file or diff away, whoever switched it.
   *
   * The overlay covers the panel body, so without this a click on "Git" while
   * a file was open changed a tab nobody could see and read as a dead button.
   * Going to the other tab *is* leaving the file — there is one panel here,
   * not two — and the file is one click away in the tree either way.
   */
  const [shownTab, setShownTab] = useState(tab)
  if (shownTab !== tab) {
    setShownTab(tab)
    setOverlay(null)
  }

  const detect = usePoll(
    (signal) =>
      dir
        ? get<GitDetect>("/git/detect", { path: dir }, signal)
        : Promise.resolve({ available: true } as GitDetect),
    15000,
    [dir],
    { enabled: Boolean(dir) },
  )

  const repoPath = detect.data?.inRoots ? detect.data.repo?.path : undefined

  const status = usePoll(
    (signal) =>
      repoPath
        ? get<GitStatus>("/git/status", { path: repoPath }, signal)
        : Promise.resolve(null as unknown as GitStatus),
    8000,
    [repoPath],
    { enabled: Boolean(repoPath) },
  )

  // Absolute path → git status, so the tree can badge a changed file wherever
  // it sits. git reports paths relative to the repository root.
  const statusMap = useMemo(() => {
    const map: Record<string, GitFileChange> = {}
    if (repoPath && status.data?.files) {
      for (const f of status.data.files) map[`${repoPath.replace(/\/$/, "")}/${f.path}`] = f
    }
    return map
  }, [repoPath, status.data])

  const treeRoot = repoPath ?? dir
  const refreshGit = () => {
    detect.refresh()
    status.refresh()
  }

  // Nothing changed once the shell has left the repository, whatever the
  // last status said.
  const changed = repoPath ? (status.data?.files.length ?? 0) : 0
  useEffect(() => {
    onChangedCount?.(changed)
  }, [changed, onChangedCount])

  return (
    <Pane flush className="relative flex-1">
      {/* The two halves are section tabs that split the strip between them:
          two small words at the left edge of a 336px column read as a label
          rather than as the panel's switch. The brand underline says which one
          you are in, the way it does under the top bar. No glyph beside the
          word — a folder in front of "Files" is the label twice — and the one
          fact worth carrying across is the count of changed files, which is
          what decides whether the git half needs a visit. A phone's bar
          carries both stops and that count, so the strip is not drawn there. */}
      {onTab && (
        <PaneHeader className="h-10 gap-0 p-0 pointer-coarse:h-12">
          <TabButton
            active={tab === "files"}
            onClick={() => onTab("files")}
            hint="The files under the shell's working directory"
          >
            Files
          </TabButton>
          <TabButton
            active={tab === "git"}
            onClick={() => onTab("git")}
            hint="The repository the shell is in — what changed, its branches and pull requests"
          >
            Git
            {changed > 0 && <ChipCount>{changed}</ChipCount>}
          </TabButton>
        </PaneHeader>
      )}

      <div className="relative flex min-h-0 flex-1 flex-col">
        {!treeRoot ? (
          <EmptyState
            className="m-3"
            icon={FolderOpen}
            title="No session"
            description="Open or pick a session and its files and git status show up here."
          />
        ) : (
          // Both tabs stay mounted, and the one you are not looking at is
          // hidden rather than unmounted. Unmounting threw away everything the
          // tree knew — which folders were open, where you had scrolled to —
          // so a glance at the git tab and back landed you at the top of a
          // collapsed tree, five clicks from where you were. Neither tab polls
          // on its own (the panel owns those requests), so the one out of
          // sight costs a render and nothing else.
          <>
            <div className={cn("flex min-h-0 flex-1 flex-col", tab !== "files" && "hidden")}>
              <FileTree
                key={treeRoot}
                root={treeRoot}
                statusMap={statusMap}
                canWrite={can("file.write")}
                canDelete={can("destructive")}
                activeFile={overlay?.kind === "file" ? overlay.path : undefined}
                onOpenFile={(path) => setOverlay({ kind: "file", path })}
                onConfirm={setConfirm}
                onChanged={refreshGit}
                onOpenInFiles={onOpenInFiles}
              />
            </div>
            <div className={cn("flex min-h-0 flex-1 flex-col", tab !== "git" && "hidden")}>
              <GitTools
                detect={detect.data}
                detectLoading={detect.loading}
                detectError={detect.error}
                status={status}
                active={tab === "git"}
                onChanged={refreshGit}
              />
            </div>
          </>
        )}

        {overlay?.kind === "file" && (
          <InlineFile
            // Keyed on the path so opening another file starts clean rather
            // than inheriting the previous file's unsaved draft.
            key={overlay.path}
            path={overlay.path}
            canWrite={can("file.write")}
            change={statusMap[overlay.path]}
            repoPath={repoPath}
            onClose={() => setOverlay(null)}
            onSaved={refreshGit}
          />
        )}
      </div>

      {confirm && <InlineConfirm request={confirm} onClose={() => setConfirm(null)} />}
    </Pane>
  )
}

function TabButton({
  active,
  onClick,
  hint,
  children,
}: {
  active: boolean
  onClick: () => void
  /** What the tab shows — the label is one word and the count beside it is
   *  the only other clue. */
  hint: string
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <ViewControl
        selected={active}
        size="md"
        className="h-auto flex-1 justify-center self-stretch"
      >
        <TooltipTrigger asChild>
          <button type="button" aria-current={active ? "page" : undefined} onClick={onClick}>
            {children}
          </button>
        </TooltipTrigger>
      </ViewControl>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  )
}

/**
 * The file viewer/editor, drawn over the panel body rather than in a sheet.
 *
 * A changed file can also be read as its diff, from the same place, without
 * going to the git tab and finding it in a list: opening a file you are in the
 * middle of editing and asking "what did I change here" is the same thought,
 * two seconds apart. The file is what opens — the diff is a toggle, because
 * most files are opened to be read or edited rather than reviewed.
 */
function InlineFile({
  path,
  canWrite,
  change,
  repoPath,
  onClose,
  onSaved,
}: {
  path: string
  canWrite: boolean
  /** This file's git status, when it has one and the shell is in a repo. */
  change?: GitFileChange
  repoPath?: string
  onClose: () => void
  onSaved: () => void
}) {
  const [file, setFile] = useState<FileContent>()
  const [draft, setDraft] = useState("")
  const [error, setError] = useState<Error>()
  const [saving, setSaving] = useState(false)
  const [showDiff, setShowDiff] = useState(false)
  // The diff, tagged with what it is a diff *of*. Holding the tag rather than
  // clearing the body when the request changes keeps every write to this state
  // inside the fetch's own callback: a synchronous reset in the effect is a
  // second render of a panel that is already re-rendering.
  const [diff, setDiff] = useState<{ key: string; body?: string; error?: Error }>()
  const [saves, setSaves] = useState(0)
  // The bar stays in the fullscreen element. Its reach already includes
  // the pane switcher below it, so a dock needs its viewport position.
  const [bar, setBar] = useState<HTMLDivElement | null>(null)
  useStackOccupant(bar, "bar", { nested: true })

  // The component is keyed on the path by its caller, so it mounts fresh for
  // each file and this only ever fetches — no synchronous reset needed.
  useEffect(() => {
    const controller = new AbortController()
    get<FileContent>("/files/read", { path }, controller.signal)
      .then((f) => {
        setFile(f)
        setDraft(f.content)
      })
      .catch((err) => !controller.signal.aborted && setError(err))
    return () => controller.abort()
  }, [path])

  // A file that is only staged has its change in the index rather than the
  // working tree — asking for the wrong one returns an empty diff and reads
  // as "no changes" for a file the list says is modified. An untracked file
  // diffs too: the server shows it against nothing, as the addition it is.
  const diffable = Boolean(change && repoPath)
  const staged = Boolean(change?.staged && !change?.worktree)

  // Re-read on every entry to the diff, and after every save: the point of
  // reading it here is that you are editing the file, so a copy from before
  // the last write is exactly the wrong answer.
  const diffKey = `${path}|${staged}|${saves}`
  const current = diff?.key === diffKey ? diff : undefined

  useEffect(() => {
    if (!showDiff || !diffable || !repoPath) return
    const controller = new AbortController()
    const root = repoPath.replace(/\/$/, "")
    const relative = path.startsWith(root + "/") ? path.slice(root.length + 1) : path
    get<{ diff: string }>(
      "/git/diff",
      { path: repoPath, file: relative, staged: staged ? "true" : undefined },
      controller.signal,
    )
      .then((res) => setDiff({ key: diffKey, body: res.diff }))
      .catch((err) => !controller.signal.aborted && setDiff({ key: diffKey, error: err }))
    return () => controller.abort()
  }, [showDiff, diffable, repoPath, path, staged, diffKey])

  const dirty = file !== undefined && draft !== file.content

  const save = async () => {
    setSaving(true)
    try {
      await put("/files/write", { path, content: draft })
      notify.success("Saved", { description: path })
      setFile((f) => (f ? { ...f, content: draft } : f))
      setSaves((n) => n + 1)
      onSaved()
    } catch (err) {
      notify.error("Could not save", err)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="absolute inset-0 z-sticky flex flex-col bg-card">
      <PaneHeader className="gap-2">
        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={path}>
          {path.split("/").pop()}
        </span>
        {change && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                aria-pressed={showDiff}
                className="shrink-0 gap-1 px-1.5 text-hint"
                onClick={() => setShowDiff((v) => !v)}
              >
                <GitMerge className="size-3.5" />
                Diff
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {showDiff
                ? "Back to the file"
                : staged
                  ? "Show what is staged for the next commit"
                  : change?.label === "untracked"
                    ? "Show the whole file as the addition it will be"
                    : "Show what changed since the last commit"}
            </TooltipContent>
          </Tooltip>
        )}
        <IconAction
          label="Close"
          tooltip="Close this file (Esc)"
          className="text-muted-foreground hover:text-foreground pointer-fine:size-6"
          onClick={onClose}
        >
          <Cross className="size-3.5" />
        </IconAction>
      </PaneHeader>
      <div className="relative min-h-0 flex-1 pointer-coarse:flex pointer-coarse:flex-col">
        {showDiff ? (
          current?.error ? (
            <ErrorState error={current.error} className="m-3" />
          ) : current?.body === undefined ? (
            <LoadingRows className="p-3" rows={6} />
          ) : (
            <DiffView
              className="h-full"
              singleFile
              body={
                current.body ||
                (dirty
                  ? "Nothing committed yet for this file — the change you are looking at is unsaved."
                  : "No textual diff (a binary file, or a change git records without content).")
              }
            />
          )
        ) : (
          <>
            {error && <ErrorState error={error} className="m-3" />}
            {!file && !error && <LoadingRows className="p-3" rows={6} />}
            {file?.binary && (
              <div className="p-4 text-xs text-muted-foreground">
                This looks like a binary file ({bytes(file.size)}); it is not shown here.
              </div>
            )}
            {file && !file.binary && (
              <CodeEditor
                className="h-full"
                value={draft}
                onChange={setDraft}
                language={file.language}
                readOnly={!canWrite}
                onSave={() => {
                  if (canWrite && dirty && !saving) void save()
                }}
              />
            )}
          </>
        )}
        {/* Save exists only while there is something to save. A Save in the
            header of every file opened to be read was a command on screen
            with nothing to do; here it arrives with the first edit, at the
            foot of the text where the eye already is, and leaves once the
            file on disk matches it again. Under a finger, keep its place
            in the column so the last line can scroll clear of the keys. */}
        {dirty && canWrite && !showDiff && (
          <div
            ref={setBar}
            data-slot="terminal-file-actions"
            className="pointer-events-none absolute inset-x-0 bottom-3 z-raised flex justify-center px-3 pointer-coarse:static pointer-coarse:my-3 pointer-coarse:shrink-0"
          >
            <div className="pointer-events-auto flex animate-rise items-center gap-1 rounded-lg border border-border-strong bg-popover py-1 pr-1 pl-3 text-popover-foreground shadow-lg">
              <span className="mr-1 text-xs text-muted-foreground">Unsaved changes</span>
              <Button
                size="xs"
                variant="ghost"
                disabled={saving}
                onClick={() => file && setDraft(file.content)}
              >
                Discard
              </Button>
              <Button
                size="xs"
                onClick={save}
                pending={saving}
                title="Write this file back to disk (Ctrl+S)"
              >
                <FloppyDisk className="size-3.5" />
                Save
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * The confirm surface for the destructive things in this panel — deleting a
 * file, discarding a change. Non-portalled on purpose (fullscreen), and a plain
 * yes/no, with the file's name shown in the body as the thing being
 * confirmed. Esc cancels, Enter confirms.
 */
function InlineConfirm({ request, onClose }: { request: ConfirmRequest; onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  const runIt = async () => {
    setBusy(true)
    try {
      await request.run()
      onClose()
    } catch (err) {
      notify.error("That did not go through", err)
      setBusy(false)
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
      if (e.key === "Enter") void runIt()
    }
    window.addEventListener("keydown", onKey, { capture: true })
    return () => window.removeEventListener("keydown", onKey, { capture: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the confirm covers the panel, so its request and onClose hold while it is open
  }, [])
  return (
    <div className="absolute inset-0 z-pane flex items-center justify-center bg-background/70 p-3 backdrop-blur-sm">
      <div className="w-full max-w-sm rounded-xl border bg-card p-4 shadow-lg">
        <p className="text-body font-medium">{request.title}</p>
        {request.body && (
          <div className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{request.body}</div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant={request.danger ? "destructive" : "default"}
            onClick={runIt}
            pending={busy}
          >
            {request.confirmLabel ?? "Confirm"}
          </Button>
        </div>
      </div>
    </div>
  )
}
