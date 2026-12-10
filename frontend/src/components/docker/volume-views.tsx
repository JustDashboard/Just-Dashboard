"use client"

import { Database } from "@/components/icons"
import type { VolumeDetail } from "@/lib/types"
import { DatabaseStorageWarning, looksLikeDatabase } from "@/components/docker/shared"
import { FileBrowser } from "@/components/files/inline-browser"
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
