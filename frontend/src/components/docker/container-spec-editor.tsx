"use client"

import { useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { CodeBracket, Eye } from "@/components/icons"
import { get, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { ContainerDetail, ContainerSpec, CreateResult, SpecPreview } from "@/lib/types"
import { createEditorDraftStore } from "@/lib/editor-drafts"
import { changedSpecFields } from "@/lib/container-configuration"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { Pane } from "@/components/panel"
import { EmptyNote, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Tag } from "@/components/tag"
import { CodeEditor } from "@/components/code-editor"
import { CopyAction } from "@/components/copy"
import { PaneBar, paneShown } from "@/components/phone-panes"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { readDraft, stopWaitLine } from "@/components/docker/container-settings"
import { YamlLines } from "@/components/docker/docker-configuration"
import type { ConfirmFn } from "./shared"

// A specification can contain cleartext credentials. This store lives in the tab,
// warns on reload and clears along with the account's other working state.
const drafts = createEditorDraftStore<string>()

type Reviewed = { spec: ContainerSpec; content: string; rendered: SpecPreview }

/** Docker's own `State.Running`: a paused or restarting container runs, and its replacement is started. */
const RUNS = new Set(["running", "paused", "restarting"])

/**
 * The replacement specification of a standalone container, as the
 * Configuration tab's Edit view works on it: the draft, what it changes, its
 * compose equivalent once previewed, and the replacement.
 *
 * Kept by the tab (not the view) so a look at Settings or Inspect mid-edit
 * comes back to the same draft. It reads the specification only once Edit has
 * been opened: it carries the environment unmasked to an administrator.
 */
export function useSpecEditor({
  detail,
  confirm,
  onChanged,
  onReplacing,
  enabled,
}: {
  detail: ContainerDetail
  confirm: ConfirmFn
  onChanged: () => void
  /**
   * Said before the replacement is asked for, and again if it fails: the
   * server removes the old container just before it answers, so a read of
   * the old one in flight then is answered 404, and the page must not take
   * that for the container going away.
   */
  onReplacing?: (replacing: boolean) => void
  enabled: boolean
}) {
  const { can } = useAuth()
  const router = useRouter()
  const source = usePoll(
    (signal) => get<ContainerSpec>(`/docker/containers/${detail.id}/spec`, undefined, signal),
    0,
    [detail.id],
    { enabled, remember: false },
  )
  const [owner] = useState(() => drafts.generation())
  const [draft, setDraft] = useState(() =>
    can("system.admin") && !detail.composeStack ? drafts.get(detail.id) : undefined,
  )
  const [reviewed, setReviewed] = useState<Reviewed>()
  const [busy, setBusy] = useState(false)
  const [replacing, setReplacing] = useState(false)
  const [failure, setFailure] = useState("")
  const original = source.data
  const saved = useMemo(() => (original ? JSON.stringify(original, null, 2) : ""), [original])
  const content = draft ?? saved
  const dirty = draft !== undefined && draft !== saved
  const read = useMemo(
    () => (original ? readDraft(content, original) : undefined),
    [content, original],
  )
  const changed = original && read?.spec ? changedSpecFields(original, read.spec) : []
  // A preview speaks for the draft it was made from, and for no later one.
  const preview = reviewed?.content === content ? reviewed : undefined
  const refusal = original?.autoRemove
    ? "Removes itself when it stops, so it cannot be replaced in place."
    : !can("destructive")
      ? "Replacing needs the destructive permission."
      : undefined

  const edit = (text: string) => {
    // Monaco can adopt CRLF after an empty draft. Compare like line endings.
    const next = text.replaceAll("\r\n", "\n")
    if (next === saved) drafts.forget(detail.id, owner)
    else drafts.set(detail.id, next, owner)
    setDraft(next === saved ? undefined : next)
    setFailure("")
  }
  const discard = () =>
    confirm({
      title: "Discard changes?",
      description: `Restore the current specification of ${detail.name}.`,
      confirmLabel: "Discard",
      action: async () => {
        edit(saved)
        setReviewed(undefined)
        return "reported"
      },
    })
  const review = async () => {
    if (!read?.spec) return
    setBusy(true)
    setFailure("")
    try {
      // As this container's replacement: with what the replacement keeps of
      // it on its own, and the settings it cannot carry (`dropped`).
      const rendered = await post<SpecPreview>(
        `/docker/containers/preview?replacing=${encodeURIComponent(detail.id)}`,
        read.spec,
      )
      setReviewed({ spec: read.spec, content, rendered })
      return true
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setBusy(false)
    }
  }
  const apply = () => {
    if (!preview || !original || refusal) return
    const spec = preview.spec
    const dropped = preview.rendered.dropped ?? []
    // The replacement keeps whether the container runs (the server decides,
    // from the container as it is when Replace is pressed).
    const runs = RUNS.has(detail.state)
    const wait = runs ? stopWaitLine(original.stopTimeoutSeconds) : undefined
    confirm({
      title: `Replace ${detail.name}`,
      confirmLabel: "Replace",
      description: [
        `Changes ${changedSpecFields(original, spec).join(", ")}.`,
        runs
          ? "The service stops while a new container takes its place; volumes stay, its logs and anything written only inside it are lost."
          : "A new container takes its place, stopped as this one is; volumes stay, its logs and anything written only inside it are lost.",
        ...(wait ? [wait] : []),
        ...(dropped.length ? [`Not carried: ${dropped.join(", ")}.`] : []),
      ].join(" "),
      action: async () => {
        setReplacing(true)
        onReplacing?.(true)
        let moved = false
        try {
          const result = await post<CreateResult>(`/docker/containers/${detail.id}/recreate`, {
            spec,
          })
          // Most replacements carry a caveat (no memory limit, a setting not
          // carried), so the title says a stopped one was left stopped too.
          if (result.warnings?.length)
            notify.warning(
              result.started ? "Replaced with caveats" : "Replaced and left stopped, with caveats",
              { description: result.warnings.join("; ") },
            )
          else
            notify.success(
              result.started ? "Replaced; check its health and logs" : "Replaced, and left stopped",
            )
          // The replacement has an id of its own and the old one is gone: a
          // read of the old one now answers 404, and the page sends a 404 to
          // the list, racing this move to the replacement.
          drafts.forget(detail.id, owner)
          setDraft(undefined)
          setReviewed(undefined)
          if (result.id === detail.id) {
            source.refresh()
            onChanged()
          } else moved = true
          router.push(`/docker/containers/${encodeURIComponent(result.id)}?tab=configure`)
          return "reported"
        } finally {
          setReplacing(false)
          if (!moved) onReplacing?.(false)
        }
      },
    })
  }
  return {
    detail,
    source,
    content,
    dirty,
    discard,
    edit,
    problem: draft !== undefined ? read?.error : undefined,
    failure,
    changed,
    preview,
    busy,
    replacing,
    refusal,
    review,
    apply,
  }
}

export type SpecEditorState = ReturnType<typeof useSpecEditor>

/** The Edit view's verbs at the strip's end: Preview, then Replace once a preview speaks for the draft. */
export function SpecTools({ editor }: { editor: SpecEditorState }) {
  if (editor.replacing)
    return <TextShimmer className="text-hint font-medium">Replacing…</TextShimmer>
  if (!editor.source.data) return null
  return (
    <>
      <Button
        size="xs"
        variant={editor.preview ? "outline" : "default"}
        pending={editor.busy}
        disabled={!editor.changed.length || !!editor.problem || editor.busy}
        onClick={() => void editor.review()}
      >
        Preview
      </Button>
      {editor.preview && (
        <Button size="xs" disabled={!!editor.refusal} onClick={editor.apply}>
          Replace
        </Button>
      )}
    </>
  )
}

type Stop = "spec" | "review"

/**
 * The draft beside its review: the JSON in the code editor with what it
 * changes at its head, and the compose it becomes once previewed. On a phone
 * the two are one pane each over a bar at the foot, and a preview moves to
 * its pane.
 */
export function SpecEditor({ editor }: { editor: SpecEditorState }) {
  const [shown, setShown] = useState<Stop>("spec")
  // A preview made on a phone is read where it lands.
  const [seen, setSeen] = useState(editor.preview)
  if (editor.preview !== seen) {
    setSeen(editor.preview)
    if (editor.preview) setShown("review")
  }
  const { source, detail } = editor
  if (source.error) return <ErrorState error={source.error} onRetry={source.refresh} />
  if (!source.data)
    return (
      <div className="min-h-0 flex-1 p-4">
        <LoadingRows />
      </div>
    )
  return (
    <>
      <div className="flex min-h-0 flex-1">
        <Pane flush className={cn("flex-1", paneShown(shown === "spec", "tool"))}>
          <div className="flex min-h-10 min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-hairline px-4 py-1.5">
            <span id="spec-title" className="text-body font-medium">
              Specification
            </span>
            {editor.dirty && <span className="text-hint text-warning">Unsaved</span>}
            {editor.changed.length > 0
              ? editor.changed.map((field) => (
                  <Tag key={field} mono hue="var(--git-modified)">
                    {field}
                  </Tag>
                ))
              : !editor.dirty && <span className="text-hint text-faint">as it runs</span>}
            {editor.dirty && (
              <Button
                variant="ghost"
                size="xs"
                className="ml-auto"
                disabled={editor.busy || editor.replacing}
                onClick={editor.discard}
              >
                Discard
              </Button>
            )}
          </div>
          {(editor.problem || editor.failure) && (
            <p
              role="alert"
              className="shrink-0 border-b border-hairline px-4 py-1.5 text-hint text-destructive"
            >
              {editor.problem || editor.failure}
            </p>
          )}
          <div className="min-h-0 flex-1" aria-labelledby="spec-title" role="group">
            <CodeEditor
              value={editor.content}
              onChange={editor.edit}
              language="json"
              filePath={`container-${detail.id}.spec.json`}
              className="h-full"
              wordWrap
            />
          </div>
        </Pane>
        <Pane
          flush
          className={cn(
            "@max-split/tool:flex-1 @split/tool:w-[min(26rem,45cqw)] @split/tool:shrink-0 @split/tool:border-l @split/tool:border-hairline",
            paneShown(shown === "review", "tool"),
          )}
        >
          <Review editor={editor} />
        </Pane>
      </div>
      <PaneBar
        until="tool"
        label="Edit"
        stops={[
          { key: "spec", label: "Specification", icon: <CodeBracket /> },
          { key: "review", label: "Review", icon: <Eye /> },
        ]}
        active={shown}
        onPick={setShown}
      />
    </>
  )
}

function Review({ editor }: { editor: SpecEditorState }) {
  const compose = editor.preview?.rendered.compose
  const dropped = editor.preview?.rendered.dropped ?? []
  const lines = useMemo(() => compose?.replace(/\n$/, "").split("\n") ?? [], [compose])
  return (
    <>
      <div className="flex min-h-10 min-w-0 shrink-0 items-center gap-2 border-b border-hairline px-4 py-1.5">
        <span className="text-body font-medium">Compose equivalent</span>
        {compose && (
          <CopyAction
            text={compose}
            label="Copy the compose equivalent"
            className="ml-auto size-6"
          />
        )}
      </div>
      {editor.refusal && (
        <p className="shrink-0 border-b border-hairline px-4 py-1.5 text-hint text-warning">
          {editor.refusal}
        </p>
      )}
      {dropped.length > 0 && (
        <p
          title="Settings the running container has that the specification has no field for"
          className="shrink-0 border-b border-hairline px-4 py-1.5 text-hint text-warning"
        >
          Not carried: {dropped.join(", ")}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto px-4 py-3 font-mono text-xs leading-relaxed">
        {compose ? (
          <YamlLines lines={lines} />
        ) : (
          <EmptyNote className="font-sans">
            {editor.changed.length ? "Preview to see it." : "Change a field to preview."}
          </EmptyNote>
        )}
      </div>
    </>
  )
}
