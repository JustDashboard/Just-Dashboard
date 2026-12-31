"use client"

import { useMemo, useState } from "react"
import { ArrowLeft } from "@/components/icons"
import { get } from "@/lib/api"
import { cn } from "@/lib/utils"
import type { ContainerDetail } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { PaneHeader } from "@/components/panel"
import { CONFIGURATION_HEADER, TOOL_GROUND } from "./detail-views"
import { ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Button } from "@/components/ui/button"
import { maskInspect, type Json } from "@/components/docker/inspect"
import { maskComposeLines, serviceExcerpt } from "@/components/docker/container-settings"
import {
  CONFIGURATION_COLUMN,
  CONFIGURATION_SCROLL,
  ComposeEditLink,
  RevealCredentialsButton,
} from "@/components/docker/docker-configuration"
import { ContainerSettings, type ComposeBlock } from "@/components/docker/container-config-settings"
import { DockerInspectSection } from "@/components/docker/container-inspect-tab"
import { SpecEditor, SpecTools, useSpecEditor } from "@/components/docker/container-spec-editor"
import type { ConfirmFn } from "./shared"

/**
 * A container's configuration: what it runs with read as a D8 settings page
 * (its Compose service block first when managed by Compose, then only the
 * non-default settings), with the Engine's full inspect document integrated
 * as an expandable section at the foot and — for a standalone container — an
 * Edit mode that opens the replacement specification workbench.
 *
 * No top Settings / Inspect segmented switcher: the structured settings and
 * raw Engine JSON live on one scrollable page, while Edit opens its own
 * workbench with a Back control beside Preview and Replace.
 */
export function ContainerConfiguration({
  detail,
  confirm,
  onChanged,
  onReplacing,
  initialInspectOpen = false,
}: {
  detail: ContainerDetail
  confirm: ConfirmFn
  /** The page reads the container again after a replacement. */
  onChanged: () => void
  /** While a replacement is made, the old container's 404 is expected. */
  onReplacing?: (replacing: boolean) => void
  /** Expand and scroll to Docker inspect when opened via `?tab=inspect`. */
  initialInspectOpen?: boolean
}) {
  const { can } = useAuth()
  const admin = can("system.admin")
  const stack = detail.composeStack
  const [editingView, setEditingView] = useState(false)
  const [settingsRevealed, setSettingsRevealed] = useState(false)
  const [inspectOpen, setInspectOpen] = useState(initialInspectOpen)
  const [inspectRevealed, setInspectRevealed] = useState(false)
  // The specification is read only once Edit is opened, and kept after.
  const [editing, setEditing] = useState(false)
  const editor = useSpecEditor({
    detail,
    confirm,
    onChanged,
    onReplacing,
    enabled: editing && !stack && admin,
  })

  const raw = usePoll(
    (signal) =>
      get<Record<string, unknown>>(`/docker/containers/${detail.id}/raw`, undefined, signal),
    0,
    [detail.id],
  )
  // The service's block, read from the file the stack page edits, when the
  // container's project has one this dashboard can read.
  const hasFile = Boolean(stack && detail.composeService)
  const file = usePoll(
    (signal) =>
      get<{ path: string; content: string }>(
        `/docker/stacks/${encodeURIComponent(stack ?? "")}/config`,
        undefined,
        signal,
      ),
    0,
    [stack],
    { enabled: hasFile },
  )

  const masked = useMemo(() => (raw.data ? maskInspect(raw.data) : undefined), [raw.data])
  const settingsDoc = settingsRevealed ? raw.data : masked?.doc
  const inspectDoc = inspectRevealed ? raw.data : masked?.doc
  const excerpt = useMemo(() => {
    if (!file.data || !detail.composeService) return undefined
    const cut = serviceExcerpt(file.data.content, detail.composeService)
    return cut && { ...cut, path: file.data.path, ...maskComposeLines(cut.lines) }
  }, [file.data, detail.composeService])
  const compose: ComposeBlock | undefined = excerpt && {
    path: excerpt.path,
    start: excerpt.start,
    lines: settingsRevealed
      ? serviceExcerpt(file.data!.content, detail.composeService!)!.lines
      : excerpt.lines,
  }
  const waitingForFile = hasFile && !file.data && !file.error
  const settingsHidden = (excerpt?.masked ?? 0) + (masked?.settings ?? 0)

  const openEdit = () => {
    setSettingsRevealed(false)
    setInspectRevealed(false)
    setEditing(true)
    setEditingView(true)
  }

  if (editingView) {
    return (
      <div
        data-slot="container-configuration"
        className={cn("flex min-h-0 min-w-0 flex-1 flex-col", TOOL_GROUND)}
      >
        <PaneHeader className={CONFIGURATION_HEADER}>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => setEditingView(false)}
            aria-label="Back to configuration"
          >
            <ArrowLeft className="size-3.5" />
            Configuration
          </Button>
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            <SpecTools editor={editor} />
          </span>
        </PaneHeader>
        <SpecEditor editor={editor} />
      </div>
    )
  }

  const actions = (
    <>
      {!waitingForFile && settingsDoc && (
        <RevealCredentialsButton
          hidden={settingsHidden}
          revealed={settingsRevealed}
          onToggle={() => setSettingsRevealed((on) => !on)}
        />
      )}
      {stack && admin ? (
        <ComposeEditLink stack={stack} />
      ) : !stack && admin ? (
        <Button size="xs" variant="outline" onClick={openEdit}>
          {editor.dirty ? "Resume edit" : "Edit"}
        </Button>
      ) : null}
    </>
  )

  return (
    <div data-slot="container-configuration" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {raw.error ? (
        <div className={CONFIGURATION_SCROLL}>
          <div className={CONFIGURATION_COLUMN}>
            <ErrorState error={raw.error} onRetry={raw.refresh} />
          </div>
        </div>
      ) : !settingsDoc ? (
        <div className={CONFIGURATION_SCROLL}>
          <div className={CONFIGURATION_COLUMN}>
            <LoadingRows />
          </div>
        </div>
      ) : (
        <div className={CONFIGURATION_SCROLL}>
          <div data-slot="settings-column" className={CONFIGURATION_COLUMN}>
            <ContainerSettings
              detail={detail}
              doc={settingsDoc}
              compose={compose}
              loadingFile={waitingForFile}
              fileError={file.error}
              retryFile={() => {
                setSettingsRevealed(false)
                file.refresh()
              }}
              actions={actions}
            />
            <DockerInspectSection
              open={inspectOpen}
              onOpenChange={(next) => {
                if (!next) setInspectRevealed(false)
                setInspectOpen(next)
              }}
              scrollOnOpen={initialInspectOpen}
              doc={inspectDoc as Record<string, Json>}
              hidden={masked?.masked ?? 0}
              revealed={inspectRevealed}
              onToggleReveal={() => setInspectRevealed((on) => !on)}
            />
          </div>
        </div>
      )}
    </div>
  )
}
