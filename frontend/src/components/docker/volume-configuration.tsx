"use client"

import { useMemo, useState } from "react"
import { get } from "@/lib/api"
import type { VolumeDetail } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { VOLUME_INSPECT, type Json } from "@/components/docker/inspect"
import { maskComposeLines, volumeEntryFor } from "@/components/docker/container-settings"
import { DockerInspectSection } from "@/components/docker/container-inspect-tab"
import {
  CONFIGURATION_COLUMN,
  CONFIGURATION_SCROLL,
  ComposeEditLink,
  RevealCredentialsButton,
} from "@/components/docker/docker-configuration"
import { composeProject } from "@/components/docker/volumes"
import { BOOKKEEPING, maskPairs, maskVolumeInspect } from "@/components/docker/volume-settings"
import { VolumeSettings, type VolumeCompose } from "@/components/docker/volume-config-settings"

/**
 * A volume's configuration: its Compose entry at the file's line numbers,
 * where its data lives in words, its own labels, and the Engine's full
 * `docker volume inspect` document integrated at the foot as an expandable
 * section (fetched lazily only when opened).
 *
 * No top Settings / Inspect segmented switcher: Edit sits directly on the
 * Compose section's title line for volumes declared in a Compose file, and
 * Settings and Docker inspect keep independent credential reveals.
 */
export function VolumeConfiguration({
  volume,
  stacks,
  stacksRead = true,
  initialInspectOpen = false,
}: {
  volume: VolumeDetail
  /** The stacks this dashboard can open, whose compose files it can read. */
  stacks: Set<string>
  /** Whether the stack list has answered, so a file that may declare it is known. */
  stacksRead?: boolean
  /** Expand and scroll to Docker inspect when opened via `?tab=inspect`. */
  initialInspectOpen?: boolean
}) {
  const { can } = useAuth()
  const admin = can("system.admin")
  const [settingsRevealed, setSettingsRevealed] = useState(false)
  const [inspectOpen, setInspectOpen] = useState(initialInspectOpen)
  const [inspectRevealed, setInspectRevealed] = useState(false)
  // The document is read the first time Docker inspect is opened, and kept after.
  const [inspected, setInspected] = useState(initialInspectOpen)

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
  const settingsVisible = admin && settingsRevealed
  const inspectVisible = admin && inspectRevealed
  const compose: VolumeCompose | undefined = entry &&
    file.data && {
      path: file.data.path,
      start: entry.start,
      external: entry.external,
      lines: settingsVisible ? entry.lines : composeMask!.lines,
    }

  const options = useMemo(() => maskPairs(volume.options), [volume.options])
  const labels = useMemo(() => maskPairs(volume.labels), [volume.labels])
  const masked = useMemo(() => (raw.data ? maskVolumeInspect(raw.data) : undefined), [raw.data])
  const inspectDoc = inspectVisible ? raw.data : masked?.doc

  // The compose file it is edited in: its project's, or the stack whose file
  // declares it external. A volume no file declares has nothing to edit.
  const editIn = project ?? (entry ? owner : undefined)
  const settingsHidden = (composeMask?.masked ?? 0) + options.masked + labels.masked
  const shown = (read: { pairs: [string, string][] }, from: Record<string, string> | undefined) =>
    settingsVisible ? Object.entries(from ?? {}) : read.pairs
  const allLabels = shown(labels, volume.labels).sort(([a], [b]) => a.localeCompare(b))

  const actions = (
    <>
      {/* Below an administrator the server has already withheld them: nothing to reveal. */}
      {admin && (
        <RevealCredentialsButton
          hidden={settingsHidden}
          revealed={settingsRevealed}
          onToggle={() => setSettingsRevealed((on) => !on)}
        />
      )}
      {admin && editIn && stacks.has(editIn) && <ComposeEditLink stack={editIn} />}
    </>
  )

  return (
    <div data-slot="volume-configuration" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {composeUnknown ? (
        <div className={CONFIGURATION_SCROLL}>
          <div data-slot="settings-waiting" className={CONFIGURATION_COLUMN}>
            <LoadingRows />
          </div>
        </div>
      ) : (
        <div className={CONFIGURATION_SCROLL}>
          <div data-slot="settings-column" className={CONFIGURATION_COLUMN}>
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
              actions={actions}
            />
            <DockerInspectSection
              scheme={VOLUME_INSPECT}
              open={inspectOpen}
              onOpenChange={(next) => {
                if (next) setInspected(true)
                else setInspectRevealed(false)
                setInspectOpen(next)
              }}
              scrollOnOpen={initialInspectOpen}
              doc={inspectDoc as Record<string, Json> | undefined}
              loading={inspected && !raw.data && !raw.error}
              error={raw.error}
              onRetry={raw.refresh}
              hidden={masked?.masked ?? 0}
              canReveal={admin}
              revealed={inspectVisible}
              onToggleReveal={() => setInspectRevealed((on) => !on)}
            />
          </div>
        </div>
      )}
    </div>
  )
}
