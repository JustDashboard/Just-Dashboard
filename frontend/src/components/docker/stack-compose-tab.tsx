"use client"

import { useState } from "react"
import { CodeWrap, Copy, MagnifyingGlass, Play, RefreshClockwise } from "@/components/icons"
import { copyText } from "@/lib/clipboard"
import type { StackDetail } from "@/lib/types"
import { useConfirm } from "@/components/confirm-dialog"
import { DiffCount } from "@/components/diff-count"
import { IconAction } from "@/components/icon-action"
import { PaneHeader } from "@/components/panel"
import { CONFIGURATION_HEADER } from "./detail-views"
import { Segments } from "@/components/segments"
import { Button } from "@/components/ui/button"
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import {
  ComposeFileStatus,
  ComposeFileView,
  useComposeFile,
  type ComposeDraft,
  type ComposeFileState,
} from "@/components/docker/stack-compose"
import { StackHistoryView, useStackHistory } from "@/components/docker/stack-history"
import {
  previewChanges,
  StackPreviewView,
  useStackPreview,
  type StackPreviewState,
} from "@/components/docker/stack-preview"
import type { ServiceReading } from "@/components/docker/stack-service-readings"

export type ComposeView = "file" | "preview" | "history"

/**
 * The stack's compose file, one tab where there were three: the file as it
 * is edited, what deploying it would change, and what earlier deploys ran.
 *
 * Compose file, Deploy preview and History were neighbouring views that each
 * answered a question about the same file — what it says, what it would do,
 * what it was — and the operator merged a container's Configuration and
 * Inspect for doing the same. They are one workbench now, as that one is: a
 * strip with the view and the view's verbs at its end, over the view, which
 * runs to the sheet's edges and owns its scrolling. The strip holds one
 * command at a time: Save while there is a draft, Deploy where deploying
 * would do something (a file just saved, or a preview that changes
 * anything), the rest behind `⋯`.
 *
 * The draft is the page's (`useComposeDraft`), so it outlives a look at
 * Preview or History and the page can mark it on its view strip; the file's
 * state is this tab's, so coming back finds the same cursor.
 */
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
  initialView = "file",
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
  /** Told of each view chosen, so the page's address and its walk to the next stack carry it. */
  onViewChange?: (view: ComposeView) => void
  draft: ComposeDraft | null
  setDraft: (draft: ComposeDraft | null) => void
}) {
  const { confirm, dialog } = useConfirm()
  const [view, setShownView] = useState<ComposeView>(initialView)
  // The page's address can move to another view while the tab is open.
  const [asked, setAsked] = useState(initialView)
  if (asked !== initialView) {
    setAsked(initialView)
    setShownView(initialView)
  }
  const setView = (next: ComposeView) => {
    setShownView(next)
    onViewChange?.(next)
  }
  const file = useComposeFile({ stack, draft, setDraft, canWrite, onSaved })
  // Kept open once seen, so the strip's Deploy does not wait on a second read.
  const [previewed, setPreviewed] = useState(initialView === "preview")
  if (view === "preview" && !previewed) setPreviewed(true)
  const preview = useStackPreview(stack.name, epoch, previewed)
  const history = useStackHistory(stack.name, epoch)

  // A restored file is a draft over the file on disk as it is read now, with
  // that read's revision, so a save still refuses a file changed since. It
  // takes the place of an unsaved edit only once the reader says so.
  const restore =
    canWrite && stack.configPath
      ? (content: string, from: string) => {
          const put = () => {
            setDraft({ content, from, original: file.original, revision: file.revision })
            file.setReview(true)
            setView("file")
          }
          if (!file.dirty || file.content === content) return put()
          confirm({
            title: "Replace your draft",
            description: <p>Your unsaved edit is replaced by the file from {from}.</p>,
            confirmLabel: "Replace",
            action: async () => put(),
          })
        }
      : undefined

  return (
    <div data-slot="stack-compose" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PaneHeader className={CONFIGURATION_HEADER}>
        <Segments
          size="inline"
          label="Compose view"
          value={view}
          options={[
            { value: "file", label: "File" },
            { value: "preview", label: "Preview" },
            // No count: one landing after the records load would move the
            // strip and the path beside it (D11), and History lists them.
            { value: "history", label: "History" },
          ]}
          onChange={setView}
        />
        {view === "file" && stack.configPath && (
          <span className="flex min-w-0 items-center gap-2 max-sm:hidden">
            <FilePath path={stack.configPath} />
            {file.content !== undefined && <ComposeFileStatus file={file} />}
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {view === "file" && (
            <FileTools file={file} canValidate={canValidate} onDeploy={onDeploy} busy={busy} />
          )}
          {view === "preview" && <PreviewTools preview={preview} onDeploy={onDeploy} busy={busy} />}
        </span>
      </PaneHeader>

      {view === "file" && (
        <ComposeFileView
          file={file}
          readings={readings}
          productOf={productOf}
          confirm={confirm}
          onDeploy={onDeploy}
        />
      )}
      {view === "preview" && (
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
      {view === "history" && (
        <StackHistoryView
          stack={stack.name}
          history={history}
          current={file.disk}
          productOf={productOf}
          onRestore={restore}
        />
      )}
      {dialog}
    </div>
  )
}

/** The file's folder quiet and its name in the foreground ink. */
function FilePath({ path }: { path: string }) {
  const cut = path.lastIndexOf("/")
  return (
    <span className="min-w-0 truncate font-mono text-hint" title={path}>
      <span className="text-muted-foreground">{path.slice(0, cut + 1)}</span>
      <span className="text-foreground">{path.slice(cut + 1)}</span>
    </span>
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
}: {
  file: ComposeFileState
  canValidate: boolean
  onDeploy?: () => void
  busy: boolean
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
      run: () => file.commands?.run("actions.find"),
    },
    {
      key: "wrap",
      label: "Wrap long lines",
      icon: CodeWrap,
      checked: file.wrap,
      run: () => file.setWrap((on) => !on),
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
            run: () => file.setDraft(null),
          },
        ]
      : []),
  ]
  return (
    <>
      {file.dirty && (
        <Button
          size="xs"
          variant={file.review ? "secondary" : "ghost"}
          aria-pressed={file.review}
          onClick={() => file.setReview((on) => !on)}
        >
          Review
          <DiffCount added={file.counts.added} removed={file.counts.removed} />
        </Button>
      )}
      {canValidate && (
        <Button
          size="xs"
          variant="outline"
          onClick={() => void file.check()}
          disabled={file.working}
        >
          Validate
        </Button>
      )}
      {file.canWrite && file.dirty ? (
        <Button
          size="xs"
          onClick={() => void file.save()}
          disabled={file.working}
          pending={file.working}
        >
          Save
        </Button>
      ) : file.saved && onDeploy ? (
        <Button size="xs" onClick={onDeploy} pending={busy}>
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
}: {
  preview: StackPreviewState
  onDeploy?: () => void
  busy: boolean
}) {
  return (
    <>
      <IconAction label="Check again" disabled={preview.loading} onClick={() => preview.refresh()}>
        <RefreshClockwise />
      </IconAction>
      {onDeploy && previewChanges(preview.data) && (
        <Button size="xs" onClick={onDeploy} pending={busy}>
          <Play className="size-3" />
          Deploy
        </Button>
      )}
    </>
  )
}
