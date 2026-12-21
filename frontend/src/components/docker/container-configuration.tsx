"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { Eye, EyeOff } from "@/components/icons"
import { get } from "@/lib/api"
import type { ContainerDetail } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { PaneHeader } from "@/components/panel"
import { CONFIGURATION_HEADER } from "./detail-views"
import { ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { SearchInput } from "@/components/search-input"
import { Segments } from "@/components/segments"
import { Button } from "@/components/ui/button"
import { maskInspect, type Json } from "@/components/docker/inspect"
import { maskComposeLines, serviceExcerpt } from "@/components/docker/container-settings"
import { ContainerSettings, type ComposeBlock } from "@/components/docker/container-config-settings"
import { InspectView } from "@/components/docker/container-inspect-tab"
import { SpecEditor, SpecTools, useSpecEditor } from "@/components/docker/container-spec-editor"
import type { ConfirmFn } from "./shared"

export type ConfigurationView = "settings" | "inspect" | "edit"

/**
 * A container's configuration, one tab where there were two: what it runs
 * with read as settings, the Engine's whole inspect document, and for a
 * standalone container the specification it can be replaced from.
 *
 * Configuration and Inspect were neighbouring tabs that answered the same
 * question twice — one a button or a JSON textarea under paragraphs, the
 * other the raw document — and the facts of how it runs sat on the Overview
 * as a third answer. They are one workbench now: a strip with the view and
 * the tab's one verb at its end (Edit: the stack's compose file for a compose
 * container, the specification for a standalone one), over the view.
 *
 * It is a workbench box (`flex min-h-0 flex-1 flex-col`, no frame): the page
 * gives it the space left by the resource header and view controls, and
 * every view owns its scrolling.
 */
export function ContainerConfiguration({
  detail,
  confirm,
  onChanged,
  onReplacing,
  initialView = "settings",
}: {
  detail: ContainerDetail
  confirm: ConfirmFn
  /** The page reads the container again after a replacement. */
  onChanged: () => void
  /** While a replacement is made, the old container's 404 is expected. */
  onReplacing?: (replacing: boolean) => void
  /** Where it opens: `inspect` for the old `?tab=inspect` address. */
  initialView?: "settings" | "inspect"
}) {
  const { can } = useAuth()
  const admin = can("system.admin")
  const stack = detail.composeStack
  const [view, setView] = useState<ConfigurationView>(initialView)
  const [revealed, setRevealed] = useState(false)
  const [query, setQuery] = useState("")
  const [section, setSection] = useState<string>()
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
  const doc = revealed ? raw.data : masked?.doc
  const excerpt = useMemo(() => {
    if (!file.data || !detail.composeService) return undefined
    const cut = serviceExcerpt(file.data.content, detail.composeService)
    return cut && { ...cut, path: file.data.path, ...maskComposeLines(cut.lines) }
  }, [file.data, detail.composeService])
  const compose: ComposeBlock | undefined = excerpt && {
    path: excerpt.path,
    start: excerpt.start,
    lines: revealed
      ? serviceExcerpt(file.data!.content, detail.composeService!)!.lines
      : excerpt.lines,
  }
  // What is hidden on the view on screen: Settings draws the service's block,
  // the command, the health check and the labels; Inspect the whole document.
  const waitingForFile = view === "settings" && hasFile && !file.data && !file.error
  const hidden =
    view === "inspect"
      ? (masked?.masked ?? 0)
      : view === "settings"
        ? (excerpt?.masked ?? 0) + (masked?.settings ?? 0)
        : 0

  const open = (next: ConfigurationView) => {
    setRevealed(false)
    if (next === "edit") setEditing(true)
    setView(next)
  }

  return (
    <div data-slot="container-configuration" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PaneHeader className={CONFIGURATION_HEADER}>
        <Segments
          size="inline"
          label="Configuration view"
          value={view === "edit" ? "" : view}
          options={[
            { value: "settings", label: "Settings" },
            { value: "inspect", label: "Inspect" },
          ]}
          onChange={open}
        />
        {view === "inspect" && (
          <SearchInput
            dense
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter fields and values"
            aria-label="Filter the inspect document"
            containerClassName="max-sm:order-last max-sm:basis-full sm:w-60"
          />
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {!waitingForFile && doc && hidden > 0 && (
            <Button
              size="xs"
              variant="ghost"
              title={
                revealed
                  ? "Hide the values that look like credentials"
                  : `${hidden} ${hidden === 1 ? "value looks" : "values look"} like a credential`
              }
              onClick={() => setRevealed((on) => !on)}
            >
              {revealed ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
              {revealed ? "Hide" : `Reveal ${hidden}`}
            </Button>
          )}
          {view === "edit" ? (
            <SpecTools editor={editor} />
          ) : stack && admin ? (
            <Button size="xs" variant="outline" asChild>
              <Link
                href={`/docker/stacks/${encodeURIComponent(stack)}?tab=compose`}
                aria-label={`Edit ${stack}'s compose file`}
              >
                Edit
              </Link>
            </Button>
          ) : !stack && admin ? (
            <Button size="xs" variant="outline" onClick={() => open("edit")}>
              {editor.dirty ? "Resume edit" : "Edit"}
            </Button>
          ) : null}
        </span>
      </PaneHeader>

      {view === "edit" ? (
        <SpecEditor editor={editor} />
      ) : raw.error ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-(--focus-inset) py-6">
          <ErrorState error={raw.error} onRetry={raw.refresh} />
        </div>
      ) : !doc ? (
        <div className="w-full max-w-3xl min-w-0 flex-1 px-(--focus-inset) pt-6">
          <LoadingRows />
        </div>
      ) : view === "inspect" ? (
        <InspectView
          doc={doc as Record<string, Json>}
          query={query}
          current={section}
          onPick={setSection}
          masked={!revealed && (masked?.masked ?? 0) > 0}
        />
      ) : (
        <ContainerSettings
          detail={detail}
          doc={doc}
          compose={compose}
          loadingFile={waitingForFile}
          fileError={file.error}
          retryFile={() => {
            setRevealed(false)
            file.refresh()
          }}
        />
      )}
    </div>
  )
}
