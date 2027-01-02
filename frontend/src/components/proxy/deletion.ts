import { answers } from "@/lib/answers"
import { del, get, post } from "@/lib/api"
import { writes } from "@/lib/in-turn"
import type { AuthFile, CaddyCertificateDelete, CertbotCert, Certificate, Job } from "@/lib/types"

type Target = AuthFile | Certificate

/** Replacing a certificate at the same path or editing a file's logins needs a new review. */
export function deletionIdentity(row: Target) {
  return JSON.stringify(
    "source" in row
      ? [row.source, row.name, row.path, row.fingerprint, row.serial, row.notAfter]
      : [row.name, row.path, [...row.users].sort()],
  )
}

/** A changed set of sites matters even when its size and the word "force" stay the same. */
export function dependencies(row: Target) {
  return JSON.stringify([
    [...row.usedBy].sort(),
    "source" in row ? [...(row.usedByStreams ?? [])].sort() : [],
  ])
}

/** Renewal and the inventory read separately. A lineage name alone can outlive its leaf. */
export function reviewedCertificate(selected: Certificate | CertbotCert, rows?: Certificate[]) {
  if (!selected.fingerprint || selected.error) return
  return rows?.find((cert) => {
    if (cert.error || cert.name !== selected.name || cert.fingerprint !== selected.fingerprint)
      return false
    return "source" in selected
      ? deletionIdentity(cert) === deletionIdentity(selected)
      : cert.source === "certbot" && cert.path === selected.certPath
  })
}

/** A single direct read checks the whole batch before the first write, including on retry. */
export function stillReviewed(selected: Certificate[], rows: Certificate[]) {
  return (
    selected.length > 0 &&
    selected.every((cert) => {
      const current = reviewedCertificate(cert, rows)
      return current && dependencies(current) === dependencies(cert)
    })
  )
}

export async function checkCertificates(
  selected: Certificate[],
  refresh: () => void,
  session: AbortSignal,
) {
  const path = "/certificates/"
  const rows = await writes.inTurn(
    [path],
    (signal) => get<Certificate[]>(path, undefined, signal),
    {
      session,
      mark: answers.mark,
    },
  )
  if (!stillReviewed(selected, rows)) {
    refresh()
    throw new Error("A certificate or what uses it changed. Review the list again.")
  }
}

/** The server compares this with the file and its users immediately before acting. */
export function certificateReview(cert: Certificate) {
  if (!cert.fingerprint || cert.error) throw new Error("This certificate could not be verified.")
  return {
    path: cert.path,
    fingerprint: cert.fingerprint,
    usedBy: cert.usedBy,
    usedByStreams: cert.usedByStreams ?? [],
  }
}

export function deleteLineages(certs: Certificate[], force: boolean, signal: AbortSignal) {
  return post<Job>(
    "/certificates/delete",
    {
      names: certs.map((cert) => cert.name),
      force,
      expect: certs.map(certificateReview),
    },
    { signal },
  )
}

export function deletePair(cert: Certificate, force: boolean, signal: AbortSignal) {
  const expect = certificateReview(cert)
  if (cert.source === "caddy")
    return del<CaddyCertificateDelete>("/certificates/caddy", {
      body: { path: cert.path, expect },
      signal,
    })
  if (cert.source !== "imported") throw new Error("This certificate cannot be deleted here.")
  return del(`/certificates/imported/${encodeURIComponent(cert.name)}`, {
    query: { force: force ? 1 : undefined },
    body: { expect },
    signal,
  })
}

/** The force flag covers every site, so check the exact list again at the press. */
export async function checkDeletion(
  row: AuthFile | undefined,
  refresh: () => void,
  session: AbortSignal,
) {
  if (!row) throw new Error("This item is no longer listed.")
  const path = "/proxy/auth-files/"
  const rows = await writes.inTurn([path], (signal) => get<AuthFile[]>(path, undefined, signal), {
    session,
    mark: answers.mark,
  })
  const id = deletionIdentity(row)
  const current = rows.find((item) => item.name === row.name && deletionIdentity(item) === id)
  if (!current || dependencies(current) !== dependencies(row)) {
    refresh()
    throw new Error("The file or what uses it changed. Review the list before deleting it.")
  }
}
