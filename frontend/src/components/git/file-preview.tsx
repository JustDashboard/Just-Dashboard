"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ApiError, get, put } from "@/lib/api"
import { bytes } from "@/lib/format"
import { notify } from "@/lib/toast"
import { copyText } from "@/lib/clipboard"
import { unifiedDiff } from "@/lib/diff"
import { onWorkingStateCleared } from "@/lib/view-state"
import type { FileContent } from "@/lib/types"
import { CodeEditor } from "@/components/code-editor"
import { ContentConflict } from "@/components/files/content-conflict"
import { DiffView } from "@/components/diff-view"
import { PreviewHeader } from "@/components/git/preview-header"
import { editFileDraft, settleFileDraft, settleFileRead } from "@/components/git/file-drafts"
import type { PreviewContext } from "@/components/git/preview-panel"
import { FloppyDisk } from "@/components/icons"
import { LoadingRows } from "@/components/loading"
import { ErrorState } from "@/components/state"
import { VerbMenu, type MenuVerb } from "@/components/verbs"
import { Button } from "@/components/ui/button"
import { MonoValue } from "@/components/wire/mono-value"

export function FilePreview({
  ctx,
  path,
  canWrite,
  onClose,
  onChanged,
}: {
  ctx: PreviewContext
  path: string
  canWrite: boolean
  onClose: () => void
  onChanged: () => void
}) {
  const [held] = useState(() => ctx.fileDrafts[path])
  const [file, setFile] = useState<FileContent | undefined>(held?.original)
  const [draft, setDraft] = useState(held?.content ?? "")
  const [error, setError] = useState<Error>()
  const [attempt, setAttempt] = useState(0)
  const reading = useRef<AbortController | null>(null)
  const refreshing = useRef<AbortController | null>(null)
  const activeDraft = ctx.fileDrafts[path]
  const saving = Boolean(activeDraft?.saving)
  const [conflict, setConflict] = useState(false)
  const [reviewing, setReviewing] = useState(held?.reviewing ?? false)
  // Monaco's input depends on the browser. Return to the element that had
  // the caret, after React removes inert, without moving it to a clicked line.
  const editorInput = useRef<HTMLElement | null>(null)
  const returnToEditor = useRef(false)
  useLayoutEffect(() => {
    if (reviewing || !returnToEditor.current) return
    returnToEditor.current = false
    editorInput.current?.focus({ preventScroll: true })
  }, [reviewing])

  // A review or discard belongs to this editor and this particular edit.
  // The memory store outlives both, including across a close and reopen.
  useLayoutEffect(() => () => refreshing.current?.abort(), [path, activeDraft])
  useEffect(() => onWorkingStateCleared(() => refreshing.current?.abort()), [])

  // A held draft may be saved before its background revision check finishes.
  // Never let that old response replace a successful save or disk reload.
  useEffect(() => {
    const controller = new AbortController()
    reading.current = controller
    // Reopening during Save must follow that write. Reading from disk now
    // could put the previous revision back under the next edit.
    if (held?.saving) {
      void held.saving.then(
        (saved) => {
          if (controller.signal.aborted) return
          setFile(saved)
          setReviewing(false)
        },
        (err) => {
          if (
            !controller.signal.aborted &&
            err instanceof ApiError &&
            err.code === "content_conflict"
          )
            setConflict(true)
        },
      )
      return () => controller.abort()
    }
    get<FileContent>("/files/read", { path }, controller.signal)
      .then((f) => {
        if (controller.signal.aborted) return
        // A reopened draft is editable while the revision check is in flight.
        if (held) {
          if (held.original.revision !== f.revision) setConflict(true)
        } else {
          setFile(f)
          setDraft(f.content)
        }
      })
      .catch((err) => !controller.signal.aborted && setError(err))
    return () => controller.abort()
  }, [held, path, attempt])

  const dirty = saving || (file !== undefined && draft !== file.content)

  const save = async () => {
    if (!file || file.binary || !canWrite || saving || !dirty) return
    if (!file.revision) {
      notify.error("Could not save", new Error("Reopen the file to read its revision."))
      return
    }
    const write = put<{ revision: string }>("/files/write", {
      path,
      content: draft,
      expectedRevision: file.revision,
    }).then(({ revision }) => ({ ...file, content: draft, revision }))
    ctx.onFileDraft(path, (current) => current && { ...current, saving: write })
    try {
      const saved = await write
      notify.success("Saved", { description: path })
      reading.current?.abort()
      setError(undefined)
      setFile(saved)
      ctx.onFileDraft(path, (current) => settleFileDraft(current, write, saved))
      setConflict(false)
      setReviewing(false)
      // A save can change the working tree, so let the status refresh.
      onChanged()
    } catch (err) {
      ctx.onFileDraft(path, (current) => settleFileDraft(current, write))
      if (err instanceof ApiError && err.code === "content_conflict") setConflict(true)
      else notify.error("Could not save", err)
    }
  }

  const refresh = async (discard = false): Promise<void | "reported"> => {
    refreshing.current?.abort()
    const controller = new AbortController()
    refreshing.current = controller
    const stale = () => controller.signal.aborted || refreshing.current !== controller
    try {
      const current = await get<FileContent>("/files/read", { path }, controller.signal)
      // The confirmation must not announce a discard that never happened.
      if (stale()) return "reported"
      if (current.binary && !discard)
        throw new Error("The file is now binary. Reload it to inspect the current version.")
      reading.current?.abort()
      setError(undefined)
      setFile(current)
      if (discard || !activeDraft) setDraft(current.content)
      ctx.onFileDraft(path, (stored) => settleFileRead(stored, activeDraft, current, discard))
      setReviewing(!discard && !!activeDraft && activeDraft.content !== current.content)
      setConflict(false)
    } catch (err) {
      if (stale()) return "reported"
      if (discard) throw err
      notify.error("Could not read the current file", err)
    } finally {
      if (refreshing.current === controller) refreshing.current = null
    }
  }
  const discard = () => {
    // The confirmation must keep the draft it names while the reader decides.
    refreshing.current?.abort()
    ctx.confirm({
      title: "Discard your changes",
      description: (
        <p>
          Your draft of <MonoValue value={path} /> is discarded and the current file is read from
          disk.
        </p>
      ),
      confirmLabel: "Discard",
      sendsNothing: true,
      action: async () => refresh(true),
    })
  }

  const name = path.split("/").pop() || path
  const state = !file
    ? error
      ? "Unavailable"
      : "Loading…"
    : file.binary || !canWrite
      ? "Read only"
      : "Saved"
  const relative = path.slice(ctx.repoPath.replace(/\/$/, "").length + 1)
  const actions: MenuVerb[] = [
    { key: "history", label: "History", disabled: saving, run: () => ctx.onFileHistory(relative) },
    {
      key: "blame",
      label: "Blame",
      disabled: saving,
      run: () => ctx.onSelect({ kind: "blame", file: relative }),
    },
    { key: "copy", label: "Copy path", run: () => void copyText(path, "Path copied") },
    ...(dirty
      ? [
          {
            key: "discard",
            label: "Discard draft",
            danger: true,
            disabled: saving,
            run: discard,
          },
        ]
      : []),
  ]

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PreviewHeader
        title={name}
        subtitle={
          dirty ? (
            <span role="status" className="text-warning">
              Unsaved
            </span>
          ) : (
            state
          )
        }
        onClose={onClose}
        trailing={
          canWrite &&
          !file?.binary && (
            <Button size="xs" onClick={save} disabled={!dirty} pending={saving}>
              <FloppyDisk className="size-3.5" />
              Save
            </Button>
          )
        }
      />
      <div className="flex min-h-10 shrink-0 items-center gap-2 px-3 pointer-coarse:min-h-11">
        <span
          dir="rtl"
          className="min-w-0 flex-1 truncate text-left font-id text-hint text-muted-foreground"
          title={path}
        >
          <bdi dir="ltr">{path.slice(0, -name.length) || "/"}</bdi>
        </span>
        {file && dirty && (
          <Button
            size="xs"
            variant="outline"
            disabled={saving}
            aria-label={reviewing ? "Edit draft" : "Review changes"}
            onClick={() => {
              returnToEditor.current = reviewing
              setReviewing(!reviewing)
              ctx.onFileDraft(path, () => ({
                content: draft,
                original: file,
                reviewing: !reviewing,
              }))
            }}
          >
            {reviewing ? "Edit draft" : "Review"}
          </Button>
        )}
        <VerbMenu label={`Actions for ${name}`} verbs={actions} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-auto">
        {error && (
          <ErrorState
            error={error}
            className="m-3"
            retryable
            onRetry={() => {
              setError(undefined)
              setAttempt((n) => n + 1)
            }}
          />
        )}
        {conflict && (
          <ContentConflict busy={saving} onReview={() => void refresh()} onReload={discard} />
        )}
        <div className="relative min-h-20 flex-1">
          {!file && !error && <LoadingRows className="p-3" rows={8} />}
          {file?.binary && (
            <div className="p-4 text-xs text-muted-foreground">
              This is a binary file ({bytes(file.size)}); it is not shown here.
            </div>
          )}
          {file && !file.binary && reviewing && (
            <DiffView
              body={unifiedDiff(file.content, draft, name) ?? "Too many changes to summarise."}
              singleFile
              className="h-full"
            />
          )}
          {/* Keep the model at its measured size under the diff. Recreating Monaco loses the caret, undo stack and scroll. */}
          {file && !file.binary && (
            <div
              className={reviewing ? "invisible absolute inset-0" : "h-full"}
              inert={reviewing}
              onFocusCapture={(event) => {
                editorInput.current = event.target
              }}
            >
              <CodeEditor
                onSave={save}
                className="h-full"
                value={draft}
                onChange={(content) => {
                  setDraft(content)
                  ctx.onFileDraft(path, (current) => editFileDraft(current, file, content))
                }}
                language={file.language}
                readOnly={!canWrite}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
