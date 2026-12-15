"use client"

import { useState } from "react"
import { ArrowCircleUp } from "@/components/icons"
import { notify } from "@/lib/toast"
import { installSentence } from "@/lib/update-offer"
import { useSelfUpdate } from "@/hooks/use-self-update"
import { Modal } from "@/components/modal"
import { Button } from "@/components/ui/button"

/**
 * "Update to 0.7.5?" — yes or not now, and nothing else to read.
 *
 * This was the shared `ConfirmDialog`, and that dialog exists for acts that
 * are awkward to undo — most of them deletions — so its command is always
 * destructive red. An update is the opposite kind of act: the operator is
 * taking something, and the dialog asking them to confirm it wore the same
 * red as "Delete database". So it has its own, with the brand face (§3: the
 * one action on the surface).
 *
 * It asks and does not explain. A dialog that also listed the releases, the
 * breaking notes and what the updater does was too much to read for a yes or
 * a no; all of that is on the Version page, where the notice's *View patch
 * notes* goes. The one thing its sentence adds is for a fork: that what is
 * about to be installed is the head of a branch and not a tagged release.
 * What is drawn is the two versions in words, *Installed* and *Latest*, the
 * way the sidebar notice says them: no marks joined by a line (#721).
 *
 * No phrase to type: the route is destructive, but installing an update is
 * not one of the unrecoverable acts that require one (security invariant 3).
 */
export function UpdateDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { report, install } = useSelfUpdate()
  const [busy, setBusy] = useState(false)
  if (!report?.latest) return null

  const target = report.latest

  const start = async () => {
    setBusy(true)
    try {
      await install("")
      onOpenChange(false)
    } catch (err) {
      notify.error(`Could not start the update to ${target}`, err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(next) => !busy && onOpenChange(next)}
      size="sm"
      title={`Update to ${target}`}
      description={installSentence(report)}
      bodyClassName="p-0"
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Not now
          </Button>
          <Button onClick={start} pending={busy}>
            <ArrowCircleUp />
            Update
          </Button>
        </>
      }
    >
      {/* Hidden from a screen reader: the description already says both
          versions, and saying them twice is noise. */}
      <dl aria-hidden className="grid grid-cols-2 gap-3 px-5 py-4" data-slot="update-versions">
        <VersionLabel label="Installed" version={report.version} />
        <VersionLabel label="Latest" version={target} next />
      </dl>
    </Modal>
  )
}

function VersionLabel({
  label,
  version,
  next = false,
}: {
  label: string
  version: string
  next?: boolean
}) {
  return (
    <div className="grid gap-0.5">
      <dt className="eyebrow">{label}</dt>
      <dd
        className={
          next
            ? "numeric text-base leading-tight font-semibold"
            : "numeric text-base leading-tight text-muted-foreground"
        }
      >
        {version}
      </dd>
    </div>
  )
}

/** Drives one UpdateDialog: the sidebar notice and the Version page each hold one. */
export function useUpdateDialog() {
  const [open, setOpen] = useState(false)
  const dialog = <UpdateDialog open={open} onOpenChange={setOpen} />
  return { openUpdate: () => setOpen(true), dialog }
}
