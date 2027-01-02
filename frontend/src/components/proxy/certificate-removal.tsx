import { ApiError, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { CertbotCert, Certificate, Job } from "@/lib/types"
import type { PollState } from "@/hooks/use-poll"
import type { ConfirmRequest } from "@/components/confirm-dialog"
import {
  certificateReview,
  checkCertificates,
  deleteLineages,
  deletePair,
  dependencies,
  reviewedCertificate,
} from "@/components/proxy/deletion"

/**
 * Keep the leaf that was selected, including from the separate Renewal list.
 * Users of that leaf can change while the dialog is open, so name them again
 * and require another review before sending force or revoking it.
 */
export function certificateRemoval(
  selected: Certificate | CertbotCert,
  mode: "delete" | "revoke",
  session: AbortSignal,
  onJob: (job: Job) => void,
  onDone?: () => void,
) {
  const { name } = selected
  const revoke = mode === "revoke"
  return (now: PollState<Certificate[]>): ConfirmRequest => {
    const cert = reviewedCertificate(selected, now.data)
    const usedBy = cert?.usedBy ?? []
    const streams = cert?.usedByStreams ?? []
    const force = usedBy.length > 0
    const inUse = force || streams.length > 0
    const caddy = cert?.source === "caddy"
    const held =
      !cert ||
      now.loading ||
      !!now.error ||
      (caddy && inUse) ||
      (revoke && cert.source !== "certbot")
    return {
      title: `${revoke ? "Revoke" : "Delete"} ${name}`,
      restsOn: now,
      held,
      comesTo: cert && dependencies(cert),
      confirmLabel: revoke ? "Revoke and delete" : inUse && !caddy ? "Delete anyway" : "Delete",
      description: now.loading ? (
        <p role="status">Checking the certificate and what uses it…</p>
      ) : now.error ? (
        <p>The certificates could not be read. Cancel and refresh the list.</p>
      ) : !cert ? (
        <p>This certificate changed or is no longer listed. Cancel and check the list again.</p>
      ) : (
        <div className="space-y-3">
          {revoke ? (
            <p className="text-destructive">
              The authority publishes that this certificate is no longer to be trusted and the files
              are deleted. There is no undo, and every client holding it starts refusing the site.
            </p>
          ) : caddy ? (
            <p>
              Caddy no longer has this certificate. Nothing is revoked, and if a route asks for{" "}
              {cert.domains.length === 1 ? "the name" : "one of its names"} later, Caddy orders a
              new one.
            </p>
          ) : (
            <p>
              {cert.source === "certbot"
                ? "certbot deletes the certificate, its key and its renewal configuration, so the renewal schedule stops renewing it. Nothing is revoked: a copy elsewhere stays valid until it expires."
                : "The certificate, its key and the copies kept when it was replaced are deleted. Import the pair again to bring it back."}
            </p>
          )}
          <code className="block font-id text-hint wrap-anywhere">{cert.path}</code>
          <code className="block font-id text-hint wrap-anywhere">SHA-256 {cert.fingerprint}</code>
          {force && (
            <>
              <p className="text-destructive">
                {caddy
                  ? "Caddy still serves this certificate. Remove the domain from these routes first."
                  : `${usedBy.length === 1 ? "This site names" : "These sites name"} it. nginx keeps serving it until its next reload, which fails for an enabled site until it names another certificate.`}
              </p>
              <ul className="space-y-1 font-id text-hint wrap-anywhere">
                {usedBy.map((site) => (
                  <li key={site}>{site}</li>
                ))}
              </ul>
            </>
          )}
          {streams.length > 0 && (
            <p className="text-destructive">
              {streams.join(", ")} {streams.length === 1 ? "uses" : "use"} this certificate for TLS.
              Change the stream configuration first.
            </p>
          )}
        </div>
      ),
      action: async (confirm) => {
        if (!cert || held) {
          throw new Error("Review the certificate again.")
        }
        await checkCertificates([cert], now.refresh, session)
        try {
          if (revoke) {
            onJob(
              await post<Job>(
                "/certificates/revoke",
                { name, expect: certificateReview(cert) },
                { confirm, signal: session },
              ),
            )
          } else if (cert.source === "certbot") {
            onJob(await deleteLineages([cert], force, session))
          } else {
            await deletePair(cert, force, session)
            notify.success(`Deleted ${name}`)
            now.refresh()
          }
        } catch (err) {
          if (
            err instanceof ApiError &&
            ["certificate_changed", "in_use", "not_found"].includes(err.code)
          )
            now.refresh()
          throw err
        }
        onDone?.()
      },
    }
  }
}
