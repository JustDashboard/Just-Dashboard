"use client"

import { useEffect, useRef } from "react"
import {
  CheckCircle,
  CodeWrap,
  Copy,
  FloppyDisk,
  MagnifyingGlass,
  Play,
  PreviewDocument,
  RefreshClockwise,
} from "@/components/icons"
import { cn } from "@/lib/utils"
import { copyText } from "@/lib/clipboard"
import { scrollBehavior } from "@/lib/motion"
import type { StackDetail } from "@/lib/types"
import { useConfirm } from "@/components/confirm-dialog"
import { DiffCount } from "@/components/diff-count"
import { IconAction } from "@/components/icon-action"
import { Panel } from "@/components/panel"
import { Section } from "@/components/section"
import { CONFIGURATION_COLUMN, CONFIGURATION_SCROLL } from "./docker-configuration"
import { Button } from "@/components/ui/button"
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import {
  ComposeFileStatus,
  ComposeFileView,
  useComposeFile,
  type ComposeDraft,
  type ComposeFileState,
} from "@/components/docker/stack-compose"
import { StackHistoryView } from "@/components/docker/stack-history"
import {
  previewChanges,
  StackPreviewView,
  useStackPreview,
  type StackPreviewState,
} from "@/components/docker/stack-preview"
import type { ServiceReading } from "@/components/docker/stack-service-readings"

export type ComposeView = "file" | "preview" | "history"

/** Keep the editor mounted while the address opens a preview or a deployment record. */
export function StackComposeTab({
  stack,
  readings,
  productOf,
  epoch,
  busy,
  onDeploy,
  onSaved,
  canWrite,
  canValidate,
  initialView: view = "file",
  onViewChange,
  draft,
  setDraft,
}: {
  stack: StackDetail
  readings: ServiceReading[]
  productOf: (service: string) => string | undefined
  /** Bumps after each compose command the page runs: Preview and History read again. */
  epoch: number
  /** A compose command is running. */
  busy: boolean
  /** Absent where the reader may not deploy. */
  onDeploy?: () => void
  /** The page reads the stack again after a save. */
  onSaved: () => void
  canWrite: boolean
  canValidate: boolean
  /** Where it opens: `preview` and `history` for the old `?tab=` addresses. */
  initialView?: ComposeView
  /** The address owns the expanded section, including on history navigation. */
  onViewChange: (view: ComposeView) => void
  draft: ComposeDraft | null
  setDraft: (draft: ComposeDraft | null) => void
}) {
  const { confirm, dialog } = useConfirm()
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const panel = scroller.current
    const target = panel?.querySelector<HTMLElement>(`[data-compose-section="${view}"]`)
    if (!panel || !target) return
    // Only Compose should move. Scrolling ancestors can push the stack header off screen.
    const frame = requestAnimationFrame(() => {
      const top = target.getBoundingClientRect().top - panel.getBoundingClientRect().top
      panel.scrollTo({ top: panel.scrollTop + top, behavior: scrollBehavior() })
    })
    return () => cancelAnimationFrame(frame)
  }, [view])
  const file = useComposeFile({ stack, draft, setDraft, canWrite, onSaved })
  const setView = (next: ComposeView) => {
    if (next === "file") file.setShown("file")
    onViewChange(next)
  }
  // A save can finish after Preview opens. Only ask about the settled file.
  const preview = useStackPreview(stack.name, epoch, view === "preview" && file.pending !== "save")
  const discard = () =>
    confirm({
      title: "Discard your draft",
      description: <p>Return to the saved compose file and lose your unsaved changes.</p>,
      confirmLabel: "Discard",
      sendsNothing: true,
      action: async () => {
        if (file.conflict) await file.refresh(true)
        else file.replaceDraft(null)
        return "reported"
      },
    })

  // A restored file is a draft over the file on disk as it is read now, with
  // that read's revision, so a save still refuses a file changed since. It
  // takes the place of an unsaved edit only once the reader says so.
  const restore =
    canWrite && stack.configPath && file.disk !== undefined && !file.working
      ? (content: string, from: string) => {
          const put = () => {
            file.replaceDraft(
              content === file.original
                ? null
                : { content, from, original: file.original, revision: file.revision },
            )
            setView("file")
          }
          if (!file.dirty || file.content === content) return put()
          confirm({
            title: "Replace your draft",
            description: <p>Your unsaved edit is replaced by the file from {from}.</p>,
            confirmLabel: "Replace",
            sendsNothing: true,
            action: async () => {
              put()
              return "reported"
            },
          })
        }
      : undefined

  const previewOpen = view === "preview"
  const historyOpen = view === "history"
  return (
    <div ref={scroller} data-slot="stack-compose" className={CONFIGURATION_SCROLL}>
      <div data-slot="settings-column" className={CONFIGURATION_COLUMN}>
        <div data-compose-section="file" className="@container/tool">
          <Section
            title={
              <span title={stack.configPath}>
                {stack.configPath?.split("/").at(-1) || "Compose file"}
              </span>
            }
            actions={
              <span className="flex min-h-7 min-w-0 flex-wrap items-center gap-1.5 pointer-coarse:min-h-11 pointer-coarse:[&_button]:min-w-11">
                {stack.configPath && file.disk !== undefined && (
                  <>
                    <span className="mr-2 @max-split/tool:hidden">
                      <ComposeFileStatus file={file} />
                    </span>
                    <FileTools
                      file={file}
                      canValidate={canValidate}
                      onDeploy={onDeploy}
                      busy={busy}
                      onDiscard={discard}
                    />
                  </>
                )}
              </span>
            }
          >
            <Panel
              framed
              className={cn(
                "h-[clamp(20rem,54dvh,42rem)]",
                // The outline is a list, so a phone's page scrolls it; the file scrolls in itself.
                file.shown === "outline" && "max-md:h-auto",
              )}
            >
              <ComposeFileView
                file={file}
                readings={readings}
                productOf={productOf}
                onDiscard={discard}
                onDeploy={onDeploy}
              />
            </Panel>
          </Section>
        </div>
        <div data-compose-section="preview" className="@container/tool">
          <Section
            title="Deploy preview"
            actions={
              <>
                {previewOpen && (
                  <PreviewTools
                    preview={preview}
                    onDeploy={onDeploy}
                    busy={busy}
                    unsaved={file.dirty}
                  />
                )}
                <Button
                  size="xs"
                  variant="outline"
                  aria-expanded={previewOpen}
                  onClick={() => setView(previewOpen ? "file" : "preview")}
                >
                  {previewOpen ? "Close" : "Preview"}
                </Button>
              </>
            }
          >
            {previewOpen && (
              <StackPreviewView
                preview={preview}
                readings={readings}
                productOf={productOf}
                onEdit={() => setView("file")}
                unsaved={file.dirty}
                filePath={stack.configPath}
                workingDir={stack.workingDir}
              />
            )}
          </Section>
        </div>
        <div data-compose-section="history" className="@container/tool">
          <Section
            title="Deployment history"
            actions={
              <Button
                size="xs"
                variant="outline"
                aria-expanded={historyOpen}
                onClick={() => setView(historyOpen ? "file" : "history")}
              >
                {historyOpen ? "Close" : "History"}
              </Button>
            }
          >
            {historyOpen && (
              // A phone's page scrolls the records and the one opened; beside each
              // other they scroll in themselves.
              <Panel framed className="h-[clamp(20rem,60dvh,42rem)] max-md:h-auto">
                <StackHistoryView
                  stack={stack.name}
                  epoch={epoch}
                  file={file}
                  productOf={productOf}
                  onRestore={restore}
                />
              </Panel>
            )}
          </Section>
        </div>
      </div>
      {dialog}
    </div>
  )
}

/**
 * The File view's verbs: Review while there is a draft, Validate, then the
 * one command — Save while there is a draft, Deploy once a save left a file
 * nothing runs yet — and the rest behind `⋯`.
 */
function FileTools({
  file,
  canValidate,
  onDeploy,
  busy,
  onDiscard,
}: {
  file: ComposeFileState
  canValidate: boolean
  onDeploy?: () => void
  busy: boolean
  onDiscard: () => void
}) {
  if (file.content === undefined) return null
  const content = file.content
  const more: VerbSpec[] = [
    {
      key: "find",
      label: "Find",
      icon: MagnifyingGlass,
      shortcut: "Ctrl F",
      disabled: !file.commands || file.review,
      run: () => {
        file.setShown("file")
        requestAnimationFrame(() => file.commands?.run("actions.find"))
      },
    },
    {
      key: "wrap",
      label: "Wrap long lines",
      icon: CodeWrap,
      checked: file.wrap,
      run: () => file.setWrap(!file.wrap),
    },
    {
      key: "copy",
      label: "Copy the file",
      icon: Copy,
      run: () => void copyText(content, "Compose file copied"),
    },
    ...(file.dirty
      ? [
          {
            key: "discard",
            label: "Discard the draft",
            icon: RefreshClockwise,
            danger: true,
            disabled: file.working,
            run: onDiscard,
          },
        ]
      : []),
  ]
  return (
    <>
      {file.dirty && (
        <IconAction
          label="Review"
          size="xs"
          className="@max-xl/tool:w-8"
          variant={file.review ? "outline" : "ghost"}
          aria-pressed={file.review}
          onClick={() => {
            file.setShown("file")
            file.setReview(!file.review || file.shown === "outline")
          }}
        >
          <PreviewDocument className="size-4 @xl/tool:hidden" />
          <span className="flex items-center gap-1 @max-xl/tool:hidden">
            Review
            <DiffCount added={file.counts.added} removed={file.counts.removed} />
          </span>
        </IconAction>
      )}
      {canValidate && (
        <IconAction
          label="Validate"
          className="@max-xl/tool:w-8"
          size="xs"
          variant="outline"
          onClick={() => void file.check()}
          disabled={file.working}
          pending={file.pending === "check"}
        >
          <CheckCircle className="size-4 @xl/tool:hidden" />
          <span className="@max-xl/tool:hidden">Validate</span>
        </IconAction>
      )}
      {file.canWrite && file.dirty ? (
        <IconAction
          label="Save"
          tooltip="Save (Ctrl+S)"
          variant="default"
          className="@max-xl/tool:w-8"
          size="xs"
          onClick={() => void file.save()}
          disabled={file.working}
          pending={file.pending === "save"}
        >
          <FloppyDisk className="size-4 @xl/tool:hidden" />
          <span className="@max-xl/tool:hidden">Save</span>
        </IconAction>
      ) : file.saved && onDeploy ? (
        <Button size="xs" variant="outline" onClick={onDeploy} pending={busy}>
          <Play className="size-3" />
          Deploy
        </Button>
      ) : null}
      <VerbMenu label="More for the compose file" verbs={more} />
    </>
  )
}

/** Preview's verbs: read it again, and Deploy where deploying would change something. */
function PreviewTools({
  preview,
  onDeploy,
  busy,
  unsaved,
}: {
  preview: StackPreviewState
  onDeploy?: () => void
  busy: boolean
  unsaved: boolean
}) {
  return (
    <>
      <IconAction label="Check again" disabled={preview.loading} onClick={() => preview.refresh()}>
        <RefreshClockwise />
      </IconAction>
      {onDeploy && !preview.error && previewChanges(preview.data) && (
        <Button size="xs" variant="outline" onClick={onDeploy} pending={busy}>
          <Play className="size-3 @max-xl/tool:hidden" />
          {unsaved ? "Deploy saved file" : "Deploy"}
        </Button>
      )}
    </>
  )
}
