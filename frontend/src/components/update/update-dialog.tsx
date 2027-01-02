"use client"

import { useState } from "react"
import { ArrowCircleUp } from "@/components/icons"
import { notify } from "@/lib/toast"
import { installSentence } from "@/lib/update-offer"
import { useSelfUpdate } from "@/hooks/use-self-update"
import { Modal, ModalDescription } from "@/components/modal"
import { Notice } from "@/components/state"
import { Button } from "@/components/ui/button"

/**
 * One last check at either entry point. The full changelog stays on Version,
 * but a person coming straight from the rail also needs the manual steps.
 * The update is a brand action and requires no typed phrase (invariant 3).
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
  const steps = report.releases.filter((release) => release.breaking)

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
      bodyClassName="space-y-4 p-4"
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
      <dl
        aria-hidden
        className="grid grid-cols-2 gap-3 @max-3xs/overlay:grid-cols-1"
        data-slot="update-versions"
      >
        <VersionLabel label="Installed" version={report.version} />
        <VersionLabel label="Latest" version={target} next />
      </dl>
      <ModalDescription className="wrap-anywhere">
        <p>{installSentence(report)} Keep this tab open while the dashboard is offline.</p>
        {(steps.length > 0 || report.breaking) && (
          <Notice title="Before you update" tone="warning">
            {steps.length > 0 ? (
              <ul className="space-y-2">
                {steps.map((release) => (
                  <li key={release.version}>
                    <strong className="numeric font-medium">{release.version}</strong>{" "}
                    {release.breakingNote || "Check the patch notes for the manual steps."}
                  </li>
                ))}
              </ul>
            ) : (
              "Check the patch notes for the manual steps."
            )}
          </Notice>
        )}
      </ModalDescription>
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
    <div className="grid min-w-0 gap-0.5 wrap-anywhere">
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
