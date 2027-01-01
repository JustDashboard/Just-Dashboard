"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ApiError, get, put } from "@/lib/api"
import { bytes } from "@/lib/format"
import { notify } from "@/lib/toast"
import { copyText } from "@/lib/clipboard"
import { unifiedDiff } from "@/lib/diff"
import type { FileContent } from "@/lib/types"
import { CodeEditor } from "@/components/code-editor"
import { ContentConflict } from "@/components/files/content-conflict"
import { DiffView } from "@/components/diff-view"
import { PreviewHeader } from "@/components/git/preview-header"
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
  const [held] = useState(() => ctx.fileDrafts?.[path])
  const [file, setFile] = useState<FileContent | undefined>(held?.original)
  const [draft, setDraft] = useState(held?.content ?? "")
  const [error, setError] = useState<Error>()
  const [attempt, setAttempt] = useState(0)
  const reading = useRef<AbortController | null>(null)
  const [saving, setSaving] = useState(false)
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

  // A held draft may be saved before its background revision check finishes.
  // Never let that old response replace a successful save or disk reload.
  useEffect(() => {
    const controller = new AbortController()
    reading.current = controller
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

  const dirty = file !== undefined && draft !== file.content

  const save = async () => {
    if (!file || file.binary || !canWrite || saving || !dirty) return
    setSaving(true)
    try {
      const result = await put<{ revision?: string }>("/files/write", {
        path,
        content: draft,
        expectedRevision: file.revision,
      })
      notify.success("Saved", { description: path })
      reading.current?.abort()
      setError(undefined)
      setFile((f) => (f ? { ...f, content: draft, revision: result.revision } : f))
      ctx.onFileDraft?.(path)
      setConflict(false)
      setReviewing(false)
      // A save can change the working tree, so let the status refresh.
      onChanged()
    } catch (err) {
      if (err instanceof ApiError && err.code === "content_conflict") setConflict(true)
      else notify.error("Could not save", err)
    } finally {
      setSaving(false)
    }
  }

  const refresh = async (discard = false) => {
    try {
      const current = await get<FileContent>("/files/read", { path })
      if (current.binary && !discard)
        throw new Error("The file is now binary. Reload it to inspect the current version.")
      reading.current?.abort()
      setError(undefined)
      setFile(current)
      if (discard) {
        setDraft(current.content)
        ctx.onFileDraft?.(path)
      } else
        ctx.onFileDraft?.(
          path,
          draft === current.content
            ? undefined
            : { content: draft, original: current, reviewing: true },
        )
      setReviewing(!discard && draft !== current.content)
      setConflict(false)
    } catch (err) {
      if (discard) throw err
      notify.error("Could not read the current file", err)
    }
  }
  const discard = () =>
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
              ctx.onFileDraft?.(path, { content: draft, original: file, reviewing: !reviewing })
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
                  ctx.onFileDraft?.(
                    path,
                    content === file.content ? undefined : { content, original: file },
                  )
                }}
                language={file.language}
                readOnly={!canWrite || saving}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
