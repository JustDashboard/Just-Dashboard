"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { Eye, EyeOff } from "@/components/icons"
import { get } from "@/lib/api"
import type { VolumeDetail } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { PaneHeader } from "@/components/panel"
import { CONFIGURATION_HEADER } from "./detail-views"
import { ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { SearchInput } from "@/components/search-input"
import { Segments } from "@/components/segments"
import { Button } from "@/components/ui/button"
import { VOLUME_INSPECT, type Json } from "@/components/docker/inspect"
import { maskComposeLines, volumeEntryFor } from "@/components/docker/container-settings"
import { InspectView } from "@/components/docker/container-inspect-tab"
import { composeProject } from "@/components/docker/volumes"
import { BOOKKEEPING, maskPairs, maskVolumeInspect } from "@/components/docker/volume-settings"
import { VolumeSettings, type VolumeCompose } from "@/components/docker/volume-config-settings"

type View = "settings" | "inspect"

/**
 * A volume's configuration, one workbench where there was a list of what
 * Docker was told: Settings reads it — its compose entry at the file's line
 * numbers, where its data lives in words, its own labels — and Inspect is the
 * Engine's `docker volume inspect` document whole, filterable, by section.
 *
 * A strip carries the view, Inspect's filter, Reveal where something is
 * masked, and the one verb at its end: Edit, for a volume a compose file
 * declares, opens that file on its stack's page. Docker cannot change a
 * volume's driver, options or labels once it is made, so a volume made any
 * other way has no Edit.
 *
 * It is a workbench box (`flex min-h-0 flex-1 flex-col`, no frame): the page
 * gives it the space left by the resource header and view controls, and
 * each view owns its scrolling.
 */
export function VolumeConfiguration({
  volume,
  stacks,
  stacksRead = true,
}: {
  volume: VolumeDetail
  /** The stacks this dashboard can open, whose compose files it can read. */
  stacks: Set<string>
  /** Whether the stack list has answered, so a file that may declare it is known. */
  stacksRead?: boolean
}) {
  const { can } = useAuth()
  const admin = can("system.admin")
  const [view, setView] = useState<View>("settings")
  const [revealed, setRevealed] = useState(false)
  const [query, setQuery] = useState("")
  const [section, setSection] = useState<string>()
  // The document is read the first time Inspect is opened, and kept after.
  const [inspected, setInspected] = useState(false)

  const raw = usePoll(
    (signal) =>
      get<Record<string, unknown>>(
        `/docker/volumes/${encodeURIComponent(volume.name)}/raw`,
        undefined,
        signal,
      ),
    0,
    [volume.name],
    { enabled: inspected },
  )

  // The file that declares it: its own project's, or — for a volume compose
  // did not make (`external`) — that of a stack whose containers mount it.
  const project = composeProject(volume)
  const key = project ? volume.labels["com.docker.compose.volume"] : undefined
  const owner = project ?? volume.usedBy.find((user) => user.stack && stacks.has(user.stack))?.stack
  const file = usePoll(
    (signal) =>
      get<{ path: string; content: string }>(
        `/docker/stacks/${encodeURIComponent(owner ?? "")}/config`,
        undefined,
        signal,
      ),
    0,
    [owner],
    { enabled: owner !== undefined && stacks.has(owner) },
  )
  // Settings opens on the compose entry, so it is drawn once whether there is
  // one is known: drawn first and the entry landing over it, Storage and the
  // labels moved down under the reader (D11).
  const composeUnknown = stacksRead
    ? owner !== undefined && stacks.has(owner) && !file.data && !file.error
    : project !== undefined || volume.usedBy.some((user) => user.stack)
  const entry = useMemo(
    () =>
      file.data
        ? volumeEntryFor(file.data.content, { name: volume.name, key, project: owner })
        : undefined,
    [file.data, volume.name, key, owner],
  )
  const composeMask = useMemo(() => (entry ? maskComposeLines(entry.lines) : undefined), [entry])
  const compose: VolumeCompose | undefined = entry &&
    file.data && {
      path: file.data.path,
      start: entry.start,
      external: entry.external,
      lines: admin && revealed ? entry.lines : composeMask!.lines,
    }

  const options = useMemo(() => maskPairs(volume.options), [volume.options])
  const labels = useMemo(() => maskPairs(volume.labels), [volume.labels])
  const masked = useMemo(() => (raw.data ? maskVolumeInspect(raw.data) : undefined), [raw.data])
  const visible = admin && revealed
  const doc = visible ? raw.data : masked?.doc

  // The compose file it is edited in: its project's, or the stack whose file
  // declares it external. A volume no file declares has nothing to edit.
  const editIn = project ?? (entry ? owner : undefined)
  const hidden =
    view === "inspect"
      ? (masked?.masked ?? 0)
      : (composeMask?.masked ?? 0) + options.masked + labels.masked
  const shown = (read: { pairs: [string, string][] }, from: Record<string, string> | undefined) =>
    visible ? Object.entries(from ?? {}) : read.pairs
  const allLabels = shown(labels, volume.labels).sort(([a], [b]) => a.localeCompare(b))

  const open = (next: View) => {
    if (next === "inspect") setInspected(true)
    if (next !== view) setRevealed(false)
    setView(next)
  }

  return (
    <div data-slot="volume-configuration" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PaneHeader className={CONFIGURATION_HEADER}>
        <Segments
          size="inline"
          label="Configuration view"
          value={view}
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
          {/* Below an administrator the server has already withheld them: nothing to reveal. */}
          {admin && hidden > 0 && (
            <Button
              size="xs"
              variant="ghost"
              title={
                revealed
                  ? "Hide the values that look like credentials"
                  : `${hidden} ${hidden === 1 ? "value looks" : "values look"} like a credential`
              }
              aria-pressed={revealed}
              onClick={() => setRevealed((on) => !on)}
            >
              {revealed ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
              {revealed ? "Hide" : `Reveal ${hidden}`}
            </Button>
          )}
          {admin && editIn && stacks.has(editIn) && (
            <Button size="xs" variant="outline" asChild>
              <Link
                href={`/docker/stacks/${encodeURIComponent(editIn)}?tab=compose`}
                aria-label={`Edit ${editIn}'s compose file`}
              >
                Edit
              </Link>
            </Button>
          )}
        </span>
      </PaneHeader>

      {view === "settings" && composeUnknown ? (
        <div
          data-slot="settings-waiting"
          className="settings-column flex-1 px-(--focus-inset) pt-6"
        >
          <LoadingRows />
        </div>
      ) : view === "settings" ? (
        <VolumeSettings
          volume={volume}
          compose={compose}
          composeFailure={
            file.error && (
              <ErrorState what="the Compose file" error={file.error} onRetry={file.refresh} />
            )
          }
          options={shown(options, volume.options)}
          own={allLabels.filter(([name]) => !BOOKKEEPING.test(name))}
          bookkeeping={allLabels.filter(([name]) => BOOKKEEPING.test(name))}
        />
      ) : raw.error ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-(--focus-inset) py-6">
          <ErrorState retryable error={raw.error} onRetry={raw.refresh} />
        </div>
      ) : !doc ? (
        <div className="settings-column flex-1 px-(--focus-inset) pt-6">
          <LoadingRows />
        </div>
      ) : (
        <InspectView
          doc={doc as Record<string, Json>}
          query={query}
          current={section}
          onPick={setSection}
          masked={!visible && (masked?.masked ?? 0) > 0}
          scheme={VOLUME_INSPECT}
        />
      )}
    </div>
  )
}
