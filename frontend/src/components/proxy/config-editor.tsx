"use client"

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react"

import { CheckCircle, Warning } from "@/components/icons"
import { notify } from "@/lib/toast"
import { ApiError, errorMessage, get, post, put } from "@/lib/api"
import { createEditorDraftStore } from "@/lib/editor-drafts"
import { plural } from "@/lib/format"
import { eventNames, isComposingKey, OWNER_SELECTOR } from "@/lib/keys"
import { cn } from "@/lib/utils"
import type { ProxyValidation, VHost } from "@/lib/types"
import { CodeEditor } from "@/components/code-editor"
import { ConfigDiff } from "@/components/proxy/config-diff"
import { unifiedDiff } from "@/lib/diff"
import { Disclosure } from "@/components/form"
import { DiscardDialog } from "@/components/discard-guard"
import { CopyButton, CopyValue } from "@/components/copy"
import { OutputReading } from "@/components/proxy/nginx-output"
import { Pane, Well } from "@/components/panel"
import { SidePanel } from "@/components/side-panel"
import { ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { ViewTabs } from "@/components/tabs"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { ConfigFileHistory } from "@/components/proxy/config-history"
import { DiagnosticList } from "@/components/proxy/diagnostic-list"
import { diffStat } from "@/components/proxy/config-tree"
import { refusalOf } from "@/components/proxy/engine-lifecycle"
import { warningCount } from "@/components/proxy/config-test"

type ConfigEditorProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** A remedy may hand off its sheet to this one before the reader returns to the report. */
  onCloseAutoFocus?: (event: Event) => void
  /** The file on the host, read and written through /proxy/config. */
  path: string
  kind: VHost["kind"]
  title: string
  readOnly?: boolean
  /** A line to reveal and mark once the file has loaded: where a config test points. */
  initialLine?: number
  /**
   * Commands for what the file belongs to, drawn beside its path. Given
   * whether a save is in flight, so a verb that would race it can wait.
   */
  actions?: (busy: boolean) => ReactNode
  /** The file is a disabled site's, which nginx does not read, so a test passes whatever it says. */
  siteDisabled?: boolean
  /** Told whether nginx was reloaded with the save. */
  onSaved?: (reloaded: boolean) => void
  /**
   * The file's kept revisions as a second view beside the editor, with
   * restore — for an administrator, where the page keeps the history.
   */
  history?: { root: string; onRestored?: () => void }
  /** The view on screen, where the page keeps it in its address. */
  view?: EditorView
  onViewChange?: (view: EditorView) => void
}

export type EditorView = "file" | "history"

type ConfigRead = { content: string; revision: string }
type ConfigDraft = ConfigRead & { original: string }
const configDrafts = createEditorDraftStore<ConfigDraft>()

/** Each file retains its dirty buffer and base revision across SPA navigation. */
export function ConfigEditor(props: ConfigEditorProps) {
  return <ConfigEditorBody key={props.open ? `${props.kind}:${props.path}` : ""} {...props} />
}

/** On a phone the four commands stand two by two, each half the foot wide. */
const COMMANDS = "contents phone-screen:[&>button]:grow phone-screen:[&>button]:basis-2/5"

/** A test's result as the editor shows it: Test config's, or the one that refused a save. */
type Shown = { from: "test" | "save"; validation: ProxyValidation }

function useConfigReview() {
  const [review, setReview] = useState<{ reload: boolean } | null>(null)
  const editorFocusRef = useRef<HTMLElement | null>(null)
  const returning = useRef(false)
  // Browser Back can arrive outside React's input events. Wait for the
  // editor to be visible again before restoring its focus and caret.
  useLayoutEffect(() => {
    if (review || !returning.current) return
    returning.current = false
    editorFocusRef.current?.focus({ preventScroll: true })
  }, [review])
  function resume() {
    returning.current = true
    setReview(null)
  }
  return { review, setReview, editorFocusRef, resume }
}

/** The file being edited, with its copy. A long path scrolls rather than push the editor down. */
function FilePath({ path }: { path: string }) {
  return (
    <CopyValue
      className="max-h-[15dvh] overflow-y-auto text-muted-foreground [&_code]:text-hint"
      wrap="anywhere"
      value={path}
      label="Copy file path"
    />
  )
}

/**
 * Saving is two steps. Save only and Save and reload show what the save
 * changes, as a diff against the file as it was read, and the same command
 * under it writes it. nginx's own test still decides; the diff is the
 * reader's look at what they are about to put in front of it, on a file
 * that keeps every site up. Panel Close asks before discarding changes;
 * other SPA exits retain them, and the tab warns before losing its memory.
 */
function ConfigEditorBody({
  open,
  onOpenChange,
  onCloseAutoFocus,
  path,
  kind,
  title,
  readOnly = false,
  initialLine,
  actions,
  siteDisabled = false,
  onSaved,
  history,
  view: givenView,
  onViewChange,
}: ConfigEditorProps) {
  const key = `${kind}:${path}`
  const [owner] = useState(() => configDrafts.generation())
  const [retained] = useState(() => (open ? configDrafts.get(key) : undefined))
  const [content, setContent] = useState(retained?.content ?? "")
  const [original, setOriginal] = useState(retained?.original ?? "")
  const originalRef = useRef(retained?.original ?? "")
  const contentRef = useRef(retained?.content ?? "")
  const revisionRef = useRef(retained?.revision ?? "")
  const [stale, setStale] = useState<ConfigRead | "gone" | "unread" | null>(null)

  const retain = () => {
    if (contentRef.current === originalRef.current) configDrafts.forget(key, owner)
    else
      configDrafts.set(
        key,
        {
          content: contentRef.current,
          original: originalRef.current,
          revision: revisionRef.current,
        },
        owner,
      )
  }
  const acknowledge = (savedContent: string, revision: string) => {
    originalRef.current = savedContent
    revisionRef.current = revision
    setOriginal(savedContent)
    retain()
  }
  const [busy, setBusy] = useState<"test" | "save">()
  const [shown, setShown] = useState<Shown | null>(null)
  // Whether the file has been read: undefined while the read is out.
  const [read, setRead] = useState<{ ok: true } | { ok: false; error: Error }>()
  const [attempt, setAttempt] = useState(0)
  // The save waiting on its diff, by the command that asked for it.
  const { review, setReview, editorFocusRef, resume } = useConfigReview()
  // A way out that would throw the changes away, waiting on the reader.
  const [leaving, setLeaving] = useState<"close" | "discard" | null>(null)
  // A line of this file a refusal or a test named, and how often it was asked for.
  const [goTo, setGoTo] = useState<{ line: number; asked: number }>()

  useEffect(() => {
    if (!open || !path) return
    const controller = new AbortController()
    configDrafts
      .settled(key)
      .then(() => get<ConfigRead>("/proxy/config", { path }, controller.signal))
      .then((r) => {
        if (controller.signal.aborted) return
        const draft = configDrafts.get(key)
        if (draft) {
          contentRef.current = draft.content
          originalRef.current = draft.original
          revisionRef.current = draft.revision
          setContent(draft.content)
          setOriginal(draft.original)
          if (r.revision !== draft.revision) setStale(r)
        } else {
          contentRef.current = r.content
          originalRef.current = r.content
          revisionRef.current = r.revision
          setContent(r.content)
          setOriginal(r.content)
        }
        setRead({ ok: true })
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        if (configDrafts.get(key)) {
          setRead({ ok: true })
          setStale(err instanceof ApiError && err.status === 404 ? "gone" : "unread")
        } else setRead({ ok: false, error: err instanceof Error ? err : new Error(String(err)) })
      })
    return () => controller.abort()
  }, [open, path, key, attempt])

  const [ownView, setOwnView] = useState<EditorView>("file")
  const view: EditorView = history ? (givenView ?? ownView) : "file"
  const setView = (next: EditorView) => {
    setOwnView(next)
    onViewChange?.(next)
  }

  const loaded = read?.ok === true
  const failed = read?.ok === false ? read.error : undefined
  const dirty = content !== original
  const name = path.split("/").pop() || path

  // A tab closed or reloaded over unsaved changes loses them as surely as the
  // panel's own close did, so the browser asks as well.
  useEffect(() => {
    if (!open || !dirty) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [open, dirty])

  const readAgain = () => {
    setRead(undefined)
    setAttempt((n) => n + 1)
  }

  const showConflict = async () => {
    setReview(null)
    setShown(null)
    setStale("unread")
    try {
      setStale(await get<ConfigRead>("/proxy/config", { path }))
    } catch (readError) {
      setStale(readError instanceof ApiError && readError.status === 404 ? "gone" : "unread")
    }
  }

  const validate = async () => {
    if (owner !== configDrafts.generation()) return
    setBusy("test")
    try {
      setShown({
        from: "test",
        validation: await post<ProxyValidation>("/proxy/validate", { kind, path, content }),
      })
    } catch (err) {
      if (err instanceof ApiError && err.code === "config_conflict") await showConflict()
      else notify.error("The config test did not run", err)
    } finally {
      setBusy(undefined)
    }
  }

  const save = async (reload: boolean) => {
    const task = saveDraft(reload)
    configDrafts.track(key, task, owner)
    await task
  }

  const saveDraft = async (reload: boolean) => {
    // Account cleanup happens before React replaces the mounted workspace.
    if (owner !== configDrafts.generation()) return
    const savedContent = contentRef.current
    const expectedRevision = revisionRef.current
    setBusy("save")
    try {
      const res = await put<{ validation?: ProxyValidation; revision: string }>("/proxy/config", {
        kind,
        path,
        content: savedContent,
        expectedRevision,
        reload,
      })
      acknowledge(savedContent, res.revision)
      setStale(null)
      setReview(null)
      setShown(null)
      // Saved and tested, but nginx never reads the file, so neither the
      // test nor a reload says anything about it.
      if (res.validation?.note) {
        notify.warning("Saved, but nginx does not read this file", {
          description: res.validation.note,
        })
      } else {
        notify.success(reload ? "Saved and reloaded" : "Saved")
      }
      onSaved?.(reload)
    } catch (err) {
      const refusal = refusalOf(err)
      if (err instanceof ApiError && err.code === "config_conflict") {
        await showConflict()
      } else if (refusal) {
        // Nothing was written. The refusal is drawn under the editor with
        // each of nginx's lines, which a toast would cut short.
        setReview(null)
        setShown({
          from: "save",
          validation: refusal.validation ?? {
            valid: false,
            output: refusal.message,
            command: kind === "caddy" ? "caddy validate" : "nginx -t",
            diagnostics: [],
          },
        })
      } else if (err instanceof ApiError && err.code === "reload_failed") {
        // The file passed the test and was written before the reload was
        // tried; a reload that failed — an engine that is stopped, say —
        // leaves it saved, which "Not applied" and a buffer still marked
        // unsaved hid.
        notify.warning("Saved, not reloaded", { description: errorMessage(err) })
        const revision = (err.body as { revision?: string } | undefined)?.revision
        acknowledge(savedContent, revision ?? "")
        if (!revision) readAgain()
        setReview(null)
        onSaved?.(false)
      } else {
        notify.error("Not applied", err)
      }
    } finally {
      setBusy(undefined)
    }
  }

  const requestClose = (next: boolean) => {
    if (busy || (!loaded && dirty)) return
    if (next || !dirty) onOpenChange(next)
    else setLeaving("close")
  }

  const editable = !readOnly && open && !failed
  const reviewingFile = editable && view === "file" && review
  const unread = siteDisabled && !shown?.validation.note && !failed
  const diff = review ? unifiedDiff(original, content, name) : undefined
  const saving = busy === "save"
  const currentDiff =
    stale && typeof stale === "object" ? unifiedDiff(stale.content, content, name) : undefined

  const backToEditing = () => {
    if (!busy && !leaving) resume()
  }

  const fileView = (
    <>
      {stale && (
        <Notice
          tone="warning"
          title={
            stale === "gone" ? "File removed — draft retained" : "File changed — draft retained"
          }
        >
          <p>Your draft is still here. Saving is paused until you review the current file.</p>
          {typeof stale === "object" ? (
            <>
              <Disclosure quiet summary="Compare current file with your draft">
                {currentDiff ? (
                  <ConfigDiff body={currentDiff} />
                ) : (
                  <Well>
                    {currentDiff === null
                      ? "Too many changes to line up; review the current file below."
                      : "Only the final line feed differs."}
                  </Well>
                )}
                <Disclosure quiet summary="Current file on disk">
                  <Well className="max-h-48 overflow-auto whitespace-pre-wrap">
                    {stale.content}
                  </Well>
                </Disclosure>
              </Disclosure>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  acknowledge(stale.content, stale.revision)
                  setStale(null)
                  setReview({ reload: false })
                }}
              >
                Review draft against current file
              </Button>
            </>
          ) : (
            <Button size="sm" variant="outline" onClick={readAgain}>
              Read current file again
            </Button>
          )}
        </Notice>
      )}
      {unread && (
        <Notice tone="warning" icon={Warning} title="nginx is not reading this file">
          The site is disabled, so a config test cannot see it — it will pass whatever is in it.
          Enable the site before trusting the result.
        </Notice>
      )}

      {failed ? (
        <ErrorState error={failed} onRetry={readAgain} />
      ) : (
        <>
          {review && (
            <ConfigReview
              name={name}
              engine={kind === "caddy" ? "Caddy" : "nginx"}
              reload={review.reload}
              shown={shown}
              diff={diff}
              active={Boolean(reviewingFile)}
              onSave={!busy && !leaving ? () => void save(review.reload) : undefined}
            />
          )}
          {/* Keep the editor mounted under the diff so Back to editing
              preserves its undo history, caret and scroll position. */}
          <Pane
            className={cn("min-h-0 flex-1 rounded-lg", review && "hidden")}
            aria-busy={!loaded || undefined}
            onFocusCapture={(event) => {
              editorFocusRef.current = event.target
            }}
          >
            {loaded ? (
              <CodeEditor
                className="h-full"
                language="ini"
                value={content}
                readOnly={readOnly || busy !== undefined}
                revealLine={goTo?.line ?? initialLine}
                revealAgain={goTo?.asked}
                onSave={() => {
                  if (!readOnly && dirty && !busy && !stale) setReview({ reload: false })
                }}
                onChange={(v) => {
                  contentRef.current = v
                  setContent(v)
                  retain()
                  setShown(null)
                }}
              />
            ) : (
              <LoadingRows rows={8} className="p-4" />
            )}
          </Pane>
        </>
      )}

      {shown && !review && (
        <TestShown
          shown={shown}
          path={path}
          onGoTo={(line) => setGoTo((was) => ({ line, asked: (was?.asked ?? 0) + 1 }))}
        />
      )}
    </>
  )

  return (
    <>
      <SidePanel
        open={open}
        onOpenChange={requestClose}
        onBack={reviewingFile ? backToEditing : undefined}
        backLabel={reviewingFile ? "Back to editing" : undefined}
        onCloseAutoFocus={onCloseAutoFocus}
        initialFocus="body"
        size="xl"
        title={
          <>
            {title}
            {dirty && <Tag tone="warning">unsaved</Tag>}
          </>
        }
        description={path}
        actions={
          open && (
            <>
              <FilePath path={path} />
              {actions?.(busy !== undefined)}
            </>
          )
        }
        bodyClassName="flex min-h-0 flex-1 flex-col gap-3 p-4"
        footer={
          !editable || view !== "file" ? undefined : review ? (
            <>
              <Button
                size="sm"
                variant="outline"
                className="phone-screen:hidden"
                onClick={backToEditing}
                disabled={saving}
              >
                Back to editing
              </Button>
              <span className="flex-1 phone-screen:hidden" />
              <Button size="sm" onClick={() => void save(review.reload)} pending={saving}>
                {saveLabel(review.reload, saving)}
              </Button>
            </>
          ) : (
            <div className={COMMANDS}>
              <Button
                size="sm"
                variant="outline"
                onClick={validate}
                pending={busy === "test"}
                disabled={!loaded || busy !== undefined}
              >
                {busy === "test" ? "Testing…" : "Test config"}
              </Button>
              <span className="flex-1 phone-screen:hidden" />
              <Button
                size="sm"
                variant="outline"
                onClick={() => setLeaving("discard")}
                disabled={!loaded || busy !== undefined || !dirty}
              >
                Discard
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setReview({ reload: false })}
                disabled={!loaded || busy !== undefined || !dirty || stale !== null}
              >
                Save only
              </Button>
              <Button
                size="sm"
                onClick={() => setReview({ reload: true })}
                disabled={!loaded || busy !== undefined || !dirty || stale !== null}
              >
                Save and reload
              </Button>
            </div>
          )
        }
      >
        {history ? (
          <Tabs
            value={view}
            onValueChange={(next) => setView(next as EditorView)}
            className="flex min-h-0 flex-1 flex-col gap-3"
          >
            <ViewTabs
              size="sm"
              className="-mt-1 border-b-0"
              label={`Views of ${name}`}
              views={[
                { key: "file", label: "File" },
                { key: "history", label: "History" },
              ]}
              value={view}
            />
            {/* Kept mounted while History is on screen, so the editor comes
                back with its buffer, undo history and scroll as they were. */}
            <TabsContent
              value="file"
              forceMount
              className="flex min-h-0 flex-1 flex-col gap-3 data-[state=inactive]:hidden"
            >
              {fileView}
            </TabsContent>
            <TabsContent value="history" className="flex min-h-0 flex-1 flex-col">
              <ConfigFileHistory
                path={path}
                root={history.root}
                onRestored={() => {
                  // The file changed under the editor. A clean buffer reads it
                  // again; a dirty one keeps its draft, and its save meets the
                  // conflict review against the restored file.
                  if (!dirty) readAgain()
                  history.onRestored?.()
                }}
              />
            </TabsContent>
          </Tabs>
        ) : (
          fileView
        )}
      </SidePanel>

      <DiscardDialog
        open={leaving !== null}
        onStay={() => setLeaving(null)}
        title={leaving === "discard" ? "Discard changes?" : "Close without saving?"}
        description={`What was typed in ${name} is thrown away.`}
        discard={leaving === "discard" ? "Discard" : "Close and discard"}
        onDiscard={() => {
          const was = leaving
          setLeaving(null)
          configDrafts.forget(key, owner)
          if (was === "close") {
            onOpenChange(false)
          } else if (stale) {
            setStale(null)
            contentRef.current = originalRef.current
            setContent(originalRef.current)
            readAgain()
          } else {
            contentRef.current = original
            setContent(original)
            setShown(null)
          }
        }}
      >
        What you typed in <span className="font-id">{name}</span> is thrown away, and the file stays
        as it is on disk.
      </DiscardDialog>
    </>
  )
}

function saveLabel(reload: boolean, saving: boolean) {
  if (saving) return reload ? "Saving and reloading…" : "Saving…"
  return reload ? "Save and reload" : "Save only"
}

function ConfigReview({
  name,
  engine,
  reload,
  shown,
  diff,
  active,
  onSave,
}: {
  name: string
  engine: string
  reload: boolean
  shown: Shown | null
  diff: string | null | undefined
  active: boolean
  onSave?: () => void
}) {
  const review = useRef<HTMLDivElement>(null)
  const press = useEffectEvent((event: KeyboardEvent) => {
    // History can cover a review that is still mounted.
    if (!active || event.defaultPrevented || isComposingKey(event)) return
    if (!eventNames(event).includes("Mod+s")) return
    if (
      !(event.target instanceof Element) ||
      event.target.closest(OWNER_SELECTOR) !== event.currentTarget
    )
      return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) onSave?.()
  })
  useLayoutEffect(() => {
    // Take focus from the hidden editor. Listen on this sheet, including
    // its footer, so Search and other dialogs keep their own keys.
    const node = review.current
    const sheet = node?.closest<HTMLElement>('[role="dialog"]')
    if (!node || !sheet) return
    node.focus({ preventScroll: true })
    const listener = (event: KeyboardEvent) => press(event)
    sheet.addEventListener("keydown", listener, true)
    return () => sheet.removeEventListener("keydown", listener, true)
  }, [])
  const stat = diff ? diffStat(diff) : undefined
  return (
    <div
      ref={review}
      role="group"
      aria-label={`Review changes to ${name}`}
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col gap-3 focus-ring-inset"
    >
      <div className="shrink-0 space-y-1 text-hint wrap-anywhere">
        <p>
          <span className="font-id font-medium">{name}</span>{" "}
          {stat && (stat.added > 0 || stat.removed > 0) && (
            <>
              <span className="numeric font-medium text-success">+{stat.added}</span>{" "}
              <span className="numeric font-medium text-destructive">−{stat.removed}</span>{" "}
            </>
          )}
          <span className={shown && !shown.validation.valid ? "text-destructive" : undefined}>
            {shown ? verdict(shown) : "Draft not yet tested"}
          </span>
        </p>
        <p>
          {reload
            ? `Reloading ${engine} applies all pending changes.`
            : `${engine} keeps running its current configuration.`}
        </p>
        <p className="text-muted-foreground">
          {engine} tests the file before it is written. A failed test leaves it unchanged. Ctrl+S
          again saves.
        </p>
      </div>
      {diff === null ? (
        <Notice title="Too many changes to show">
          The buffer differs from the file in more places than can be lined up here. Saving writes
          the whole buffer. Back to editing returns to it.
        </Notice>
      ) : diff === "" ? (
        <Notice title="Only the end of the file changes">
          The last line gains or loses its line feed. Every line reads as it did.
        </Notice>
      ) : (
        <Pane className="min-h-[min(12rem,34dvh)] flex-1 overflow-hidden rounded-lg">
          <ConfigDiff body={diff ?? ""} />
        </Pane>
      )}
    </div>
  )
}

function verdict({ validation, from }: Shown) {
  if (!validation.valid)
    return from === "save" ? "Not saved: the config test refuses it" : "Config is refused"
  const warnings = warningCount(validation)
  return warnings > 0 ? `Valid with ${plural(warnings, "warning")}` : "Config is valid"
}

/**
 * What a test of the buffer said, or why a save was refused: the verdict, a
 * row for each of the engine's lines — a line in this file one press from
 * the editor — and the whole output folded under them.
 */
function TestShown({
  shown,
  path,
  onGoTo,
}: {
  shown: Shown
  path: string
  onGoTo: (line: number) => void
}) {
  const { validation } = shown
  const warnings = warningCount(validation)
  const diagnostics = validation.diagnostics ?? []
  const title = verdict(shown)
  const output = validation.output && (
    <>
      <Well
        tabIndex={0}
        className="mb-2 max-h-40 wrap-anywhere whitespace-pre-wrap focus-ring-inset select-text"
      >
        {validation.output}
      </Well>
      <CopyButton label="Copy output" text={validation.output} />
    </>
  )
  const tone = !validation.valid ? "danger" : warnings > 0 ? "warning" : "success"
  return (
    <OutputReading
      result={shown}
      label={title}
      className="max-h-[45%] shrink-0 space-y-3 overflow-y-auto"
    >
      <Notice tone={tone} icon={tone === "success" ? CheckCircle : Warning} title={title}>
        {validation.note && <p>{validation.note}</p>}
      </Notice>
      {diagnostics.length > 0 && (
        <DiagnosticList
          diagnostics={diagnostics}
          canOpen={(file, line) => file === path && line !== undefined}
          openLabel={(line) => `Go to line ${line}`}
          onOpen={(place) => place.line && onGoTo(place.line)}
        />
      )}
      {output && diagnostics.length > 0 ? (
        <Disclosure quiet summary={`${validation.command || "Test"} output`}>
          {output}
        </Disclosure>
      ) : (
        output
      )}
    </OutputReading>
  )
}
