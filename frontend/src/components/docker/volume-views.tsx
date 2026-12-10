"use client"

import { Database } from "@/components/icons"
import { timestamp } from "@/lib/format"
import type { VolumeDetail } from "@/lib/types"
import { DatabaseStorageWarning, looksLikeDatabase } from "@/components/docker/shared"
import { redactOption } from "@/components/docker/volumes"
import { FileBrowser } from "@/components/files/inline-browser"
import { Detail, DetailList } from "@/components/detail-list"
import { Panel, PanelHeader } from "@/components/panel"
import { EmptyState } from "@/components/state"

/**
 * What is in the volume: the file browser every page embeds, clamped to the
 * volume's own directory. It was a section of the sheet under three others;
 * it is the view the page opens on, because "what is in it" is the question a
 * volume is opened with.
 */
export function VolumeFiles({ volume }: { volume: VolumeDetail }) {
  // A volume nothing mounts is not a database anybody is running, whatever it
  // is called: the warning is about writing underneath a live process.
  const databaseFiles =
    volume.usedBy.length > 0 &&
    looksLikeDatabase(volume.name, ...volume.usedBy.flatMap((u) => [u.name, u.destination]))
  if (!volume.mountpoint) {
    return (
      <EmptyState
        icon={Database}
        title="Its files are not on this server"
        description={
          <>
            <span className="font-mono">{volume.driver}</span> keeps this volume somewhere this
            dashboard cannot read. The containers that mount it see its contents.
          </>
        }
      />
    )
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {databaseFiles && <DatabaseStorageWarning />}
      <FileBrowser
        root={volume.mountpoint}
        label={volume.name}
        emptyNote="Nothing has been written to this volume yet."
        // The volume's header already opens it in Files.
        openInFiles={false}
      />
    </div>
  )
}

/** What Docker was told: the driver and its options, and every label on it. */
export function VolumeConfiguration({ volume }: { volume: VolumeDetail }) {
  const options = Object.entries(volume.options ?? {})
  const labels = Object.entries(volume.labels).sort(([a], [b]) => a.localeCompare(b))
  return (
    <div className="flex min-w-0 flex-col gap-8">
      <Panel plain>
        <PanelHeader title="What Docker was told" />
        <DetailList className="pt-3">
          <Detail label="Name">
            <span className="font-mono break-all">{volume.name}</span>
          </Detail>
          <Detail label="Driver">
            <span className="font-mono">{volume.driver}</span>
          </Detail>
          <Detail label="Scope">{volume.scope}</Detail>
          <Detail label="Created" className="numeric">
            {volume.createdAt ? timestamp(volume.createdAt) : "—"}
          </Detail>
          <Detail label="On disk at">
            <span className="font-mono break-all">{volume.mountpoint || "—"}</span>
          </Detail>
          {options.map(([key, value]) => (
            <Detail key={`o-${key}`} label={key}>
              <span className="font-mono break-all">{redactOption(key, value)}</span>
            </Detail>
          ))}
        </DetailList>
      </Panel>
      <Panel plain>
        <PanelHeader title="Labels" count={labels.length > 0 && labels.length} />
        {labels.length > 0 ? (
          <DetailList className="pt-3">
            {labels.map(([key, value]) => (
              <Detail key={key} label={<span className="font-mono">{key}</span>}>
                <span className="font-mono break-all text-muted-foreground">{value || "—"}</span>
              </Detail>
            ))}
          </DetailList>
        ) : (
          <p className="pt-3 text-body text-muted-foreground">No labels.</p>
        )}
      </Panel>
    </div>
  )
}
