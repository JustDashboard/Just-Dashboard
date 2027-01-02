"use client"

import { useRef, useState } from "react"
import { Trash } from "@/components/icons"
import { errorMessage } from "@/lib/api"
import { certSource, cleanupTicked, unusedDeletable } from "@/lib/certificates"
import { calendarDate, plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { Certificate, Job } from "@/lib/types"
import { useReadSession } from "@/hooks/use-auth"
import type { PollState } from "@/hooks/use-poll"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { Modal } from "@/components/modal"
import { ROW_BLEED } from "@/components/row-list"
import { Notice } from "@/components/state"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { cn } from "@/lib/utils"
import { SOURCE_LABELS } from "@/components/proxy/certificate-inventory"
import {
  checkCertificates,
  deleteLineages,
  deletePair,
  deletionIdentity as identity,
  stillReviewed,
} from "@/components/proxy/deletion"

/**
 * The certificates nothing on this server serves, as a checklist to delete:
 * certbot's lineages, the imports and what Caddy holds, expired or not.
 * Offered only when there is one.
 *
 * It was "Delete expired and unused" over lineages and imports only, so a
 * server whose every certificate is Caddy's — routes left by deleted
 * deployments, each with a certificate Caddy kept — was offered nothing. Each
 * line names the certificate and where it came from. One Caddy holds, which
 * it would order again, is ticked; a lineage or import is listed unticked,
 * expired or not, since it may be kept for something this server cannot see.
 *
 * Lineages go through one certbot job, which revokes nothing; imports and
 * Caddy's are removed at once, each checked again by the server, which keeps
 * one a site or a route has started serving since.
 */
export function UnusedCleanup({
  inventory,
  certbotBusy,
  certbotGone,
  onJob,
}: {
  inventory: PollState<Certificate[]>
  certbotBusy: boolean
  /** certbot is not here to delete its lineages with. */
  certbotGone: boolean
  onJob: (job: Job) => void
}) {
  const session = useReadSession()
  const unread = inventory.loading || !!inventory.error || !inventory.data
  const candidates = (inventory.data ?? []).filter(
    (cert) =>
      cert.fingerprint && unusedDeletable(cert) && !(cert.source === "certbot" && certbotGone),
  )
  const [open, setOpen] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [review, setReview] = useState<Certificate[]>()
  const [failures, setFailures] = useState<Map<string, string>>()
  const [pending, setPending] = useState(false)
  if (!open && candidates.length === 0) return null

  const remaining = failures
    ? candidates.filter((cert) => failures.has(identity(cert)))
    : candidates
  const chosen = remaining.filter((cert) => selected.has(identity(cert)))
  const waiting = certbotBusy && (review ?? chosen).some((cert) => cert.source === "certbot")
  const changed = review && (review.length !== chosen.length || !stillReviewed(review, chosen))
  const start = () => {
    setSelected(new Set(candidates.filter(cleanupTicked).map(identity)))
    setFailures(undefined)
    setOpen(true)
  }
  const toggle = (key: string) =>
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const submit = async (confirmed: Certificate[]): Promise<"reported"> => {
    // Keep the final question tied to the inventory the operator reviewed.
    const lineages = confirmed.filter((cert) => cert.source === "certbot")
    if (lineages.length && certbotBusy) throw new Error("Wait for certbot to finish.")
    if (unread || changed) {
      throw new Error("The unused certificates changed. Cancel and review the list again.")
    }
    await checkCertificates(confirmed, inventory.refresh, session)
    setPending(true)
    const failed = new Map<string, string>()
    let removed = 0
    for (const cert of confirmed.filter((c) => c.source !== "certbot")) {
      try {
        await deletePair(cert, false, session)
        removed++
      } catch (err) {
        failed.set(identity(cert), `${cert.name}: ${errorMessage(err)}`)
      }
    }
    if (lineages.length > 0) {
      try {
        onJob(await deleteLineages(lineages, false, session))
      } catch (err) {
        for (const cert of lineages)
          failed.set(identity(cert), `${cert.name}: ${errorMessage(err)}`)
      }
    }
    setPending(false)
    if (failed.size) {
      setFailures(failed)
      setSelected(new Set(failed.keys()))
    } else {
      if (removed > 0) notify.success(`Deleted ${plural(removed, "certificate")}`)
      setOpen(false)
    }
    inventory.refresh()
    return "reported"
  }

  return (
    <>
      <Notice
        className="mt-4"
        data-slot="unused-cleanup"
        title={plural(candidates.length, "unused certificate")}
        action={
          <Button size="xs" variant="danger" disabled={unread} onClick={start}>
            <Trash className="size-3.5" />
            Delete unused
          </Button>
        }
      />
      <Modal
        open={open}
        onOpenChange={(next) => !pending && setOpen(next)}
        initialFocus={cancel}
        title="Delete unused certificates"
        description="Certificates nothing on this server serves, to delete."
        footer={
          <>
            <Button
              ref={cancel}
              variant="outline"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              disabled={unread || pending || chosen.length === 0 || waiting}
              onClick={() => setReview(chosen)}
              variant="outline"
            >
              Review {plural(chosen.length, "certificate")}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-body text-muted-foreground">
            Nothing is revoked. Caddy orders a new certificate if a route asks for the name again; a
            certbot lineage goes with its renewal, and an import with its key. One that something
            starts serving before this runs is kept.
          </p>
          {failures && (
            <Notice live="alert" tone="danger" title="Some certificates were not deleted">
              {Array.from(failures, ([key, message]) => (
                <p className="wrap-anywhere" key={key}>
                  {message}
                </p>
              ))}
              {remaining.length === 0 && <p>None of these is still listed as unused.</p>}
            </Notice>
          )}
          {waiting && (
            <p className="text-hint text-muted-foreground">
              certbot is running. Its lineages can be deleted once it finishes.
            </p>
          )}
          <ul aria-label="Unused certificates" className="divide-y divide-hairline">
            {remaining.map((cert) => {
              const id = `cleanup-${cert.source}-${cert.path}`
              return (
                <li
                  key={cert.path}
                  className={cn("flex min-w-0 items-center gap-3 py-2.5", ROW_BLEED)}
                >
                  <Checkbox
                    id={id}
                    disabled={pending}
                    checked={selected.has(identity(cert))}
                    onCheckedChange={() => toggle(identity(cert))}
                  />
                  <label htmlFor={id} className="min-w-0 flex-1">
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                      <span className="text-body font-medium wrap-anywhere">{cert.name}</span>
                      <Tag>{SOURCE_LABELS[certSource(cert)]}</Tag>
                    </span>
                    <span className="block text-hint wrap-anywhere text-muted-foreground">
                      {cert.domains.join(", ") || "No names reported"} ·{" "}
                      {cert.expired ? "expired" : "valid until"} {calendarDate(cert.notAfter)}
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
        </div>
      </Modal>
      <ConfirmDialog
        request={
          review
            ? {
                title: `Delete ${plural(review.length, "unused certificate")}`,
                confirmLabel: `Delete ${plural(review.length, "certificate")}`,
                restsOn: inventory,
                held: unread || changed || waiting,
                description: (
                  <>
                    {changed ? (
                      <p role="status">
                        The unused certificates changed. Cancel and review the list again.
                      </p>
                    ) : unread ? (
                      <p role="status">The current certificates could not be verified.</p>
                    ) : waiting ? (
                      <p role="status">Wait for certbot to finish.</p>
                    ) : null}
                    <p>
                      Nothing is revoked. Imports lose their keys and certbot stops renewing deleted
                      lineages.
                    </p>
                    <ul className="mt-3 space-y-3">
                      {review.map((cert) => (
                        <li key={identity(cert)} className="wrap-anywhere">
                          <strong>{cert.name}</strong> · {SOURCE_LABELS[certSource(cert)]}
                          <code className="block font-id text-hint">{cert.path}</code>
                          {cert.fingerprint && (
                            <code className="block font-id text-hint">
                              SHA-256 {cert.fingerprint}
                            </code>
                          )}
                        </li>
                      ))}
                    </ul>
                  </>
                ),
                action: () => submit(review),
              }
            : null
        }
        onOpenChange={(next) => !next && setReview(undefined)}
      />
    </>
  )
}
