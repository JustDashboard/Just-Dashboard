"use client"

import { diffCounts } from "@/lib/line-diff"
import { useEffect, useMemo, useRef, useState } from "react"
import { CodeBracket, ListUnordered } from "@/components/icons"
import { ApiError, get, post, put } from "@/lib/api"
import { useBelow } from "@/lib/breakpoints"
import { bytes, plural } from "@/lib/format"
import { usePanelSize } from "@/lib/panel-size"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { rowChosen } from "@/components/row-list"
import { useMemoryDraft } from "@/lib/view-state"
import type { ComposeValidation, StackDetail } from "@/lib/types"
import { CodeEditor, type EditorCommands } from "@/components/code-editor"
import { Explain } from "@/components/explain"
import { MessageMark } from "@/components/message-mark"
import { Pane, PaneFooter } from "@/components/panel"
import { PaneBar, paneShown } from "@/components/phone-panes"
import { ResizeHandle } from "@/components/resize-handle"
import { EmptyNote, EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status, StatusDot } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { ComposeDiff, ServiceLabel } from "@/components/docker/stack-diff"
import { bucketTone, type ServiceReading } from "@/components/docker/stack-service-readings"
import {
  composeOutline,
  errorLine,
  lineDiff,
  outlineAt,
  type OutlineSection,
} from "@/components/docker/stack-views"

/**
 * An edit that has not been saved: kept for as long as the page's JavaScript
 * lives, so looking at Preview or at another stack and coming back does not
 * throw it away — and only in memory, never in the browser's storage, because
 * a compose file holds whatever passwords were written into it. A reload loses
 * it, and the stack page asks before one while it holds an edit.
 */
export type ComposeDraft = { content: string; from?: string; original?: string; revision?: string }

export function useComposeDraft(stack: string) {
  return useMemoryDraft<ComposeDraft | null>(`docker.stack.${stack}.draft`, null)
}

type Config = { path: string; content: string; revision?: string }

/**
 * The compose file as the Compose tab works on it: the file on disk, the
 * draft over it, whether compose takes it, and saving it.
 *
 * The file heading, preview and history all need the same draft and validation result.
 */
export function useComposeFile({
  stack,
  draft,
  setDraft,
  canWrite,
  onSaved,
}: {
  stack: StackDetail
  draft: ComposeDraft | null
  setDraft: (draft: ComposeDraft | null) => void
  canWrite: boolean
  onSaved: () => void
}) {
  const [disk, setDisk] = useState<string>()
  const [original, setOriginal] = useState<string>()
  const [revision, setRevision] = useState<string>()
  const [conflict, setConflict] = useState(false)
  const [fetchError, setFetchError] = useState<Error>()
  const [attempt, setAttempt] = useState(0)
  const draftRef = useRef(draft)
  useEffect(() => {
    draftRef.current = draft
  }, [draft])
  const [validation, setValidation] = useState<ComposeValidation>()
  const [pending, setPending] = useState<"check" | "save" | "refresh">()
  const working = pending !== undefined
  const [saved, setSaved] = useState(false)
  // A heading action can need the editor even while a phone shows the outline.
  const [shown, setShown] = useState<Stop>("file")
  // A version handed over from History opens on its differences.
  const [review, setReview] = useState(() => Boolean(draft?.from))
  const phone = useBelow("sm")
  const [wrap, setWrap] = useState<boolean>()
  const [commands, setCommands] = useState<EditorCommands>()
  const [cursor, setCursor] = useState({ line: 1, column: 1, selected: 0 })
  const [reveal, setReveal] = useState<{ line: number; again: number }>()
  const url = `/docker/stacks/${encodeURIComponent(stack.name)}/config`

  useEffect(() => {
    if (!stack.configPath) return
    const controller = new AbortController()
    get<Config>(url, undefined, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setFetchError(undefined)
        setDisk(res.content)
        setOriginal(draftRef.current?.original ?? res.content)
        setRevision(draftRef.current?.revision ?? res.revision)
        if (draftRef.current?.original !== undefined && draftRef.current.original !== res.content)
          setConflict(true)
      })
      .catch((err) => !controller.signal.aborted && setFetchError(err as Error))
    return () => controller.abort()
  }, [url, stack.configPath, attempt])

  const content = draft?.content ?? original
  const dirty = draft !== null && original !== undefined && draft.content !== original
  const outline = useMemo(() => composeOutline(content ?? ""), [content])
  const changes = useMemo(
    () =>
      dirty && original !== undefined && content !== undefined ? lineDiff(original, content) : [],
    [dirty, original, content],
  )

  const edit = (next: string) => {
    setSaved(false)
    setValidation(undefined)
    setDraft(next === original ? null : { content: next, from: draft?.from, original, revision })
  }
  // The old draft's validation (including Save anyway) never describes a
  // replacement from History or the file we come back to after discarding.
  const replaceDraft = (next: ComposeDraft | null) => {
    setSaved(false)
    setValidation(undefined)
    setReview(Boolean(next))
    setShown("file")
    setReveal(undefined)
    setDraft(next)
  }
  const jump = (line: number) => {
    setShown("file")
    setReview(false)
    setReveal((prev) => ({ line, again: (prev?.again ?? 0) + 1 }))
  }

  const check = async () => {
    if (working || content === undefined) return
    setShown("file")
    setPending("check")
    try {
      const res = await post<ComposeValidation>(
        `/docker/stacks/${encodeURIComponent(stack.name)}/validate`,
        { content },
      )
      setValidation(res)
      const line = res.valid ? undefined : errorLine(res.error)
      if (line) jump(line)
    } catch (err) {
      notify.error("Could not validate the file", err)
    } finally {
      setPending(undefined)
    }
  }

  const save = async (force = false) => {
    if (working || !dirty || content === undefined || !canWrite) return
    setShown("file")
    setPending("save")
    try {
      const res = await put<{ validation: ComposeValidation; revision?: string }>(url, {
        content,
        force,
        expectedRevision: revision,
      })
      setDisk(content)
      setOriginal(content)
      setRevision(res.revision)
      setConflict(false)
      setDraft(null)
      setValidation(res.validation)
      setReview(false)
      setSaved(true)
      onSaved()
    } catch (err) {
      if (err instanceof ApiError && err.code === "content_conflict") setConflict(true)
      else if (err instanceof ApiError && err.code === "compose_invalid") {
        setValidation({ valid: false, error: err.message, services: [] })
        const line = errorLine(err.message)
        if (line) jump(line)
      } else {
        notify.error("Could not save", err)
      }
    } finally {
      setPending(undefined)
    }
  }

  /** Reads the file on disk again: under the draft to review it, or in its place. */
  const refresh = async (discard = false) => {
    if (working) return
    setPending("refresh")
    try {
      const current = await get<Config>(url)
      setDisk(current.content)
      setOriginal(current.content)
      setRevision(current.revision)
      replaceDraft(
        discard || content === undefined || content === current.content
          ? null
          : { content, from: draft?.from, original: current.content, revision: current.revision },
      )
      setConflict(false)
    } catch (err) {
      if (discard) throw err
      notify.error("Could not read the current file", err)
    } finally {
      setPending(undefined)
    }
  }

  return {
    stack,
    canWrite,
    disk,
    original,
    revision,
    content,
    dirty,
    draft,
    replaceDraft,
    conflict,
    loadError: stack.configPath ? fetchError : undefined,
    retry: () => setAttempt((n) => n + 1),
    validation,
    working,
    pending,
    saved,
    shown,
    setShown,
    review: dirty && review,
    setReview,
    wrap: wrap ?? phone,
    setWrap,
    commands,
    setCommands,
    cursor,
    setCursor,
    reveal,
    outline,
    at: outlineAt(outline, cursor.line),
    changes,
    counts: diffCounts(changes),
    edit,
    jump,
    check,
    save,
    refresh,
  }
}

export type ComposeFileState = ReturnType<typeof useComposeFile>

/**
 * Whether what is on screen is what is on disk, and whether compose would
 * take it. An answer to Validate comes before "Unsaved changes": a draft is
 * what is validated, and an edit clears the answer, so it is always the
 * screen's. Review and the view strip's dot still say the draft is unsaved.
 */
export function ComposeFileStatus({ file }: { file: ComposeFileState }) {
  const { validation, dirty, pending } = file
  if (pending) {
    const label = { check: "Validating…", save: "Saving…", refresh: "Reading…" }[pending]
    return <Status tone="unknown" label={label} className="shrink-0" />
  }
  if (validation && !validation.valid)
    return <Status tone="danger" label="Compose rejects this" className="shrink-0" />
  if (validation?.valid)
    return (
      <Status
        tone="running"
        label={`Valid · ${plural(validation.services.length, "service")}`}
        className="shrink-0"
      />
    )
  if (dirty) return <Status tone="warning" label="Unsaved changes" className="shrink-0" />
  return <Status tone="stopped" label="Saved" className="shrink-0" />
}

type Stop = "file" | "outline"
const SIDE = { base: 240, min: 180, max: 420 }

/**
 * The editor shares its frame with the outline of the file's
 * sections as a side column the reader can widen, and a status line that says
 * where the cursor is in the stack's terms ("services · api"), not only in
 * lines. What is said about the file — a draft from History, a file changed
 * on disk, compose refusing it, a save nothing runs yet — is one line across
 * the top of the editor, never a paragraph.
 *
 * On a phone the outline is a pane of its own under one switcher; picking a
 * line in it goes back to the file at that line.
 */
export function ComposeFileView({
  file,
  readings,
  productOf,
  onDiscard,
  onDeploy,
}: {
  file: ComposeFileState
  readings: ServiceReading[]
  productOf: (service: string) => string | undefined
  onDiscard: () => void
  onDeploy?: () => void
}) {
  const [width, setWidth, resetWidth] = usePanelSize("docker.stack.compose.outline", SIDE.base)
  const side = Math.min(Math.max(width, SIDE.min), SIDE.max)
  const { stack, content, shown, setShown } = file

  if (!stack.configPath) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
        <EmptyState
          icon={CodeBracket}
          title="No compose file here"
          description="The file Compose used is unavailable on this server."
        />
      </div>
    )
  }
  if (file.loadError)
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
        <ErrorState what="the compose file" error={file.loadError} onRetry={file.retry} />
      </div>
    )

  const path = stack.configPath
  const lines = content === undefined ? 0 : content.split("\n").length
  return (
    <>
      <div className="flex min-h-0 flex-1">
        <Pane
          flush
          aria-label="Outline"
          className={cn(
            "relative shrink-0 @max-split/tool:flex-1 @split/tool:w-[min(var(--outline),45cqw)] @split/tool:border-r @split/tool:border-hairline",
            paneShown(shown === "outline", "tool"),
          )}
          style={{ "--outline": `${side}px` } as React.CSSProperties}
        >
          {content === undefined ? (
            <div className="p-2">
              <LoadingRows rows={6} />
            </div>
          ) : (
            <Outline
              outline={file.outline}
              at={file.at}
              readings={readings}
              productOf={productOf}
              onJump={file.jump}
            />
          )}
          <ResizeHandle
            side="left"
            label="Outline width"
            value={side}
            min={SIDE.min}
            max={SIDE.max}
            onChange={(px, commit) => setWidth(Math.min(Math.max(px, SIDE.min), SIDE.max), commit)}
            onReset={resetWidth}
            className="absolute inset-y-0 -right-1 z-sticky lg:hidden @split/tool:block"
          />
        </Pane>
        <Pane flush className={cn("min-w-0 flex-1", paneShown(shown === "file", "tool"))}>
          <FileLine file={file} onDiscard={onDiscard} onDeploy={onDeploy} />
          <div className="relative min-h-0 flex-1" role="group" aria-label={path}>
            {content === undefined ? (
              <div className="p-4">
                <LoadingRows rows={8} />
              </div>
            ) : (
              <>
                <CodeEditor
                  value={content}
                  onChange={file.edit}
                  language="yaml"
                  readOnly={!file.canWrite || file.working}
                  wordWrap={file.wrap}
                  filePath={path}
                  onSave={file.canWrite ? () => void file.save() : undefined}
                  onCursorChange={file.setCursor}
                  onReady={file.setCommands}
                  revealLine={file.reveal?.line}
                  revealAgain={file.reveal?.again}
                  className={cn("h-full", file.review && "invisible")}
                />
                {file.review && (
                  <div
                    aria-label="Changes"
                    role="region"
                    className="absolute inset-0 overflow-y-auto bg-card p-4"
                  >
                    <ComposeDiff lines={file.changes} productOf={productOf} />
                  </div>
                )}
              </>
            )}
          </div>
          <PaneFooter className="flex-nowrap justify-between gap-x-4 px-3 text-hint text-muted-foreground">
            <span className="numeric min-w-0 truncate">
              Ln {file.cursor.line}, Col {file.cursor.column}
              {file.cursor.selected > 0 && ` · ${file.cursor.selected} selected`} ·{" "}
              {plural(lines, "line")} ·{" "}
              {content === undefined ? "…" : bytes(new TextEncoder().encode(content).length)}
            </span>
            {file.at.section && (
              <span className="min-w-0 truncate">
                {file.at.section}
                {file.at.child && <span className="text-foreground"> · {file.at.child}</span>}
              </span>
            )}
          </PaneFooter>
        </Pane>
      </div>
      <PaneBar
        className="px-2 pt-2"
        until="tool"
        label="Compose file"
        stops={[
          { key: "file", label: "File", icon: <CodeBracket /> },
          { key: "outline", label: "Outline", icon: <ListUnordered /> },
        ]}
        active={shown}
        onPick={setShown}
      />
    </>
  )
}

/**
 * The one line said about the file, worst first: changed on disk under the
 * draft, compose refusing it, a version from History not yet saved, a save
 * that nothing runs yet. One height, under the heading, never a box.
 */
function FileLine({
  file,
  onDiscard,
  onDeploy,
}: {
  file: ComposeFileState
  onDiscard: () => void
  onDeploy?: () => void
}) {
  const line = "flex min-h-9 shrink-0 items-center gap-2 px-3 text-hint pointer-coarse:min-h-11"
  if (file.conflict) {
    return (
      <div role="alert" className={line}>
        <span className="min-w-0 flex-1 py-1">
          <MessageMark tone="warning" />
          <span className="font-medium">Changed on disk.</span>{" "}
          <span className="text-muted-foreground @max-md/tool:sr-only">Your draft is kept.</span>
        </span>
        <Button
          size="xs"
          variant="outline"
          disabled={file.working}
          onClick={() => void file.refresh()}
        >
          Review current file
        </Button>
        <Button size="xs" variant="ghost" disabled={file.working} onClick={onDiscard}>
          Discard
        </Button>
      </div>
    )
  }
  const { validation } = file
  if (validation && !validation.valid) {
    const bad = errorLine(validation.error)
    return (
      <div role="alert" className={line}>
        <Explain
          face="term"
          side="bottom"
          label="Validation error"
          tip={validation.error}
          contentClassName="max-h-64 overflow-y-auto font-mono whitespace-pre-wrap wrap-anywhere"
          className="min-w-0 flex-1 truncate text-left font-mono text-destructive"
        >
          <MessageMark tone="danger" />
          {validation.error ?? "Compose rejects this file"}
        </Explain>
        {bad && (
          <Button size="xs" variant="outline" onClick={() => file.jump(bad)}>
            Line {bad}
          </Button>
        )}
        {file.canWrite && file.dirty && (
          <Button
            size="xs"
            variant="ghost"
            disabled={file.working}
            onClick={() => void file.save(true)}
          >
            Save anyway
          </Button>
        )}
      </div>
    )
  }
  if (file.draft?.from && file.dirty && !validation) {
    return (
      <div className={line}>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          The file from <span className="text-foreground">{file.draft.from}</span> · not saved
        </span>
        <Button size="xs" variant="ghost" disabled={file.working} onClick={onDiscard}>
          Discard
        </Button>
      </div>
    )
  }
  // The heading's status says this beside the outline; on a phone it has no room
  // for it, so Validate's answer is this line there, and read out everywhere.
  if (validation?.valid && !file.saved) {
    return (
      <div role="status" className={cn(line, "@split/tool:sr-only")}>
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-success">Valid.</span>{" "}
          <span className="text-muted-foreground">
            Compose reads {plural(validation.services.length, "service")}.
          </span>
        </span>
      </div>
    )
  }
  if (file.saved && !file.dirty) {
    return (
      <div role="status" className={line}>
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-success">Saved.</span>{" "}
          <span className="text-muted-foreground">
            {onDeploy ? "Not deployed yet." : "The stack runs the old file until it is deployed."}
          </span>
        </span>
      </div>
    )
  }
  return null
}

/**
 * The file's sections and what is under each, a press from its line. A
 * service is drawn as it is in the table, with the state it is in now, so
 * the outline is also a reading of which part of the file is failing.
 */
function Outline({
  outline,
  at,
  readings,
  productOf,
  onJump,
}: {
  outline: OutlineSection[]
  at: { section?: string; child?: string }
  readings: ServiceReading[]
  productOf: (service: string) => string | undefined
  onJump: (line: number) => void
}) {
  const row =
    "flex h-7 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left focus-ring-inset transition-colors hover:bg-row-hover pointer-coarse:h-11"
  if (!outline.length) return <EmptyNote dense>No sections in this file.</EmptyNote>
  return (
    <nav aria-label="Outline" className="min-h-0 flex-1 overflow-y-auto p-1.5">
      {outline.map((section) => (
        <div key={section.key} className="mb-1.5 last:mb-0">
          <button
            type="button"
            onClick={() => onJump(section.line)}
            aria-current={(at.section === section.key && !at.child) || undefined}
            title={section.key}
            className={cn(
              row,
              "font-id text-hint text-muted-foreground",
              at.section === section.key && !at.child && [rowChosen, "text-foreground"],
            )}
          >
            <span className="min-w-0 flex-1 truncate">{section.key}</span>
            <span className="numeric text-faint">{section.line}</span>
          </button>
          {section.children.length > 0 && (
            <ul>
              {section.children.map((child) => {
                const here = at.section === section.key && at.child === child.key
                const reading =
                  section.key === "services" ? readings.find((r) => r.key === child.key) : undefined
                return (
                  <li key={child.key}>
                    <button
                      type="button"
                      onClick={() => onJump(child.line)}
                      title={child.key}
                      aria-current={here || undefined}
                      className={cn(row, "pl-4", here && rowChosen)}
                    >
                      {section.key === "services" ? (
                        <ServiceLabel
                          name={child.key}
                          product={productOf(child.key)}
                          muted={reading?.bucket === "missing"}
                          className="flex-1"
                        />
                      ) : (
                        <span className="min-w-0 flex-1 truncate font-id text-hint">
                          {child.key}
                        </span>
                      )}
                      {reading && (
                        <StatusDot
                          tone={bucketTone(reading.bucket)}
                          live={reading.state === "running"}
                          label={reading.word}
                          className="shrink-0"
                        />
                      )}
                      <span className="numeric w-6 shrink-0 text-right text-hint text-faint">
                        {child.line}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      ))}
    </nav>
  )
}
