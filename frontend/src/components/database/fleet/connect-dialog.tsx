"use client"

import type { DbFleetEntry } from "@/lib/types"
import { Modal } from "@/components/modal"
import type { Engine } from "@/components/database/engine"
import { ConnectDetails } from "@/components/database/connect/connect-details"

/**
 * The connection string hub, opened from a card's menu on the control center
 * so an operator does not have to leave the list just to grab a URL or snippet.
 *
 * Uses the same masked-first construction as `ConnectPopover`: opening reveals
 * nothing and audits nothing, and Show or Copy reads the real string from the
 * audited `GET /databases/{id}/url` route only for an administrator.
 */
export function ConnectDialog({
  entry,
  engine,
  admin,
  onClose,
}: {
  entry: DbFleetEntry
  engine: Engine
  admin: boolean
  onClose: () => void
}) {
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Connect to ${entry.name}`}
      size="md"
    >
      <div data-slot="connect-dialog" className="flex min-w-0 flex-col gap-3">
        <ConnectDetails
          key={entry.id}
          conn={entry}
          engine={engine}
          admin={admin}
          version={entry.versionNumber}
        />
      </div>
    </Modal>
  )
}
