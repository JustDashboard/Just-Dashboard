import { CERT_SORTS, certState, certWatched } from "@/lib/certificates"
import { plural } from "@/lib/format"
import type { Certificate } from "@/lib/types"

/** How many certificates the overview names; the rest are the Certificates page's. */
export const CERTIFICATES_SHOWN = 5

/**
 * The overview's certificates: the few that want the reader first, and one
 * line for the section's head that says where the whole set stands.
 *
 * A certificate Caddy holds for a name nothing routes runs out as expected
 * (`certWatched`), so it is neither counted in the head nor named ahead of
 * one a site serves.
 */
export function certificateDigest(certificates: Certificate[]): {
  shown: Certificate[]
  head?: { text: string; tone?: "warning" | "danger" }
} {
  const watched = certificates.filter(certWatched)
  const rest = certificates.filter((cert) => !certWatched(cert))
  const ordered = [...[...watched].sort(CERT_SORTS.urgency), ...[...rest].sort(CERT_SORTS.urgency)]
  const shown = ordered.slice(0, CERTIFICATES_SHOWN)

  const refused = watched.filter((cert) => {
    const state = certState(cert)
    return state !== "valid" && state !== "expiring"
  }).length
  const due = watched.filter((cert) => certState(cert) === "expiring").length
  if (refused > 0) {
    // One that browsers refuse leads; one that only runs out soon is still said.
    const text = due > 0 ? `${refused} not valid, ${due} due for renewal` : `${refused} not valid`
    return { shown, head: { text, tone: "danger" } }
  }
  if (due > 0) return { shown, head: { text: `${due} due for renewal`, tone: "warning" } }
  const next = [...watched].sort((a, b) => a.daysLeft - b.daysLeft)[0]
  if (!next) return { shown }
  return { shown, head: { text: `next expiry in ${plural(Math.max(0, next.daysLeft), "day")}` } }
}

/**
 * Where a certificate came from, in the word under its name: certbot renews
 * its own and an imported file does not, which is what the days left mean
 * differently.
 */
export function certificateOrigin(cert: Pick<Certificate, "selfSigned" | "source">): string {
  if (cert.selfSigned) return "self-signed"
  if (cert.source.startsWith("nginx:")) return "named by a site"
  return cert.source
}
