import { covers } from "@/lib/cidr"
import type { DbTLS } from "@/lib/types"
import { plural } from "@/lib/format"
import { agree } from "@/components/database/kit/figures"

/**
 * What the TLS section says and asks, worked out from what the server reported.
 * No React.
 */

/**
 * A published server can still return a loopback example when it has no
 * public address to put in its certificate. Label the command we can copy.
 */
export function tlsClientTitle(host: string, exposure: DbTLS["exposure"]): string {
  const address = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
  if (
    exposure === "local" ||
    address === "localhost" ||
    covers("127.0.0.0/8", address) ||
    covers("::1", address) ||
    covers("::ffff:127.0.0.0/104", address)
  )
    return "From this server"
  if (!address || address === "0.0.0.0" || address === "::") return "TLS client"
  switch (exposure) {
    case "public":
      return "From another machine"
    case "private":
      return "From the private network"
    case "allowlist":
      return "From an allowed address"
    default:
      return "TLS client"
  }
}

/** A change the section can make. */
export type TLSChange = "on" | "allow" | "require" | "off" | "renew"

const DAY = 24 * 60 * 60 * 1000

/** Whole days from now to an instant; negative once it has passed. */
export function daysUntil(iso: string | undefined, now: number): number | undefined {
  if (!iso) return undefined
  const at = new Date(iso).getTime()
  return Number.isNaN(at) ? undefined : Math.floor((at - now) / DAY)
}

/** The state in two words, for the section's head. */
export function tlsState(tls: Pick<DbTLS, "supported" | "enabled" | "require" | "canOptional">): {
  word: string
  on: boolean
} {
  if (!tls.enabled && !tls.supported) return { word: "Not managed here", on: false }
  if (!tls.enabled) return { word: "Off", on: false }
  if (!tls.canOptional) return { word: "TLS only", on: true }
  return { word: tls.require ? "TLS required" : "TLS allowed", on: true }
}

/** What the server's port accepts, as the caption under it in the section's picture. */
export function portWords(
  tls: Pick<DbTLS, "supported" | "enabled" | "require" | "canOptional">,
): string {
  if (!tls.enabled) {
    return tls.supported
      ? "speaks plain text: the password and the data can be read on the way"
      : "its own configuration decides"
  }
  if (!tls.canOptional) return "speaks TLS and nothing else"
  return tls.require ? "refuses a client without TLS" : "takes TLS or plain text"
}

/** The certificate's lifetime as a sentence, with the day the renewal takes it up. */
export function certificateLife(
  tls: Pick<DbTLS, "notAfter" | "renewAt" | "renewedAt">,
  now: number,
): string {
  const left = daysUntil(tls.notAfter, now)
  if (left === undefined) return "—"
  if (left < 0) return "Expired"
  if (left === 0) return "Ends today"
  const renewIn = daysUntil(tls.renewAt, now)
  const base = `${plural(left, "day")} left`
  return renewIn !== undefined && renewIn > 0 ? base : `${base}, renews on its own`
}

/**
 * What a change does, for the dialog that asks. Every one of these recreates
 * the container; the dialog says so, and what the people who connect should
 * expect.
 */
export function changeEffects(
  change: TLSChange,
  tls: Pick<DbTLS, "linked" | "canOptional" | "container">,
  engine: string,
  publishedPooler?: string,
): { title: string; confirm: string; lead: string; cautions: string[] } {
  const container = tls.container ?? "the container"
  const restart = `Recreates ${container} with the certificate mounted. The data is kept. Every open session is dropped while the container is replaced.`
  const linked =
    tls.linked > 0
      ? [
          `${plural(tls.linked, "deployment environment")} ${agree(tls.linked, "reaches", "reach")} this database by its internal name. Once TLS is required, each has to connect with TLS.${
            engine === "PostgreSQL"
              ? " Redeploy each one to take the new string; node-postgres also needs the certificate."
              : ""
          }`,
        ]
      : []
  switch (change) {
    case "on":
      return {
        title: `Turn on TLS for ${engine}`,
        confirm: "Turn on",
        lead: restart,
        cautions: tls.canOptional
          ? [
              "Plain text is still accepted until you require TLS. This dashboard's own connection starts verifying the certificate now.",
            ]
          : [
              "This engine's port speaks one protocol, so plain text stops being accepted. Anything that connects without TLS has to be changed.",
              ...linked,
            ],
      }
    case "require":
      return {
        title: `Require TLS for ${engine}`,
        confirm: "Require",
        lead: restart,
        cautions: [
          "A client that does not use TLS is refused from now on.",
          ...linked,
          ...(publishedPooler
            ? [
                `${publishedPooler} (PgBouncer) is brought back to this server: it does not encrypt.`,
              ]
            : []),
        ],
      }
    case "allow":
      return {
        title: `Allow plain text for ${engine}`,
        confirm: "Allow",
        lead: restart,
        cautions: ["Clients may connect without TLS again."],
      }
    case "renew":
      return {
        title: `Renew the certificate of ${engine}`,
        confirm: "Renew",
        lead: `Issues a new certificate, writes it under the running ${container} and asks the engine to read it. No session is dropped.`,
        cautions: [
          "If the engine cannot read it while running, the container is restarted, which drops every open session.",
        ],
      }
    case "off":
      return {
        title: `Turn off TLS for ${engine}`,
        confirm: "Turn off",
        lead: `Recreates ${container} the way it was before, and removes the certificate. The data is kept. Every open session is dropped while the container is replaced.`,
        cautions: ["Anything that connects with TLS has to stop using it."],
      }
  }
}

/** The audit-free summary toast after a change. */
export function changedWords(change: TLSChange, name: string): string {
  switch (change) {
    case "on":
      return `${name} now speaks TLS`
    case "require":
      return `${name} refuses connections without TLS`
    case "allow":
      return `${name} accepts plain text again`
    case "off":
      return `${name} no longer speaks TLS`
    case "renew":
      return `${name} has a new certificate`
  }
}

/**
 * What a linked application is given, in a sentence. Its traffic stays on this
 * server's internal network either way; what it cannot do without a copy of the
 * authority is check the certificate.
 */
export function applicationsWords(applications: DbTLS["applications"]): string | undefined {
  switch (applications) {
    case "plain":
      return "Linked applications are given the connection string they had before TLS, and still connect without it."
    case "unverified":
      return "Linked applications are given a connection string that uses TLS and does not check the certificate. Give them the CA certificate to have them check it."
    case "needsCA":
      return "A Redis URL has no setting to skip the check, so linked applications need the CA certificate to connect."
    default:
      return undefined
  }
}

/** The names a certificate carries, addresses first as the server sends them. */
export function namesLine(names: string[]): string {
  return names.join(", ")
}

/** The first characters of an authority's fingerprint, grouped to be read aloud. */
export function shortFingerprint(hex: string): string {
  return (
    hex
      .slice(0, 16)
      .toUpperCase()
      .match(/.{1,4}/g)
      ?.join(" ") ?? ""
  )
}
