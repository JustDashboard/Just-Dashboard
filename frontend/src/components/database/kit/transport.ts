import type { DbAccess } from "@/lib/types"

/**
 * What a published database port does about encryption, in the words the pages
 * that publish it and hand out its string share.
 */

type Reading = Pick<DbAccess, "encryption" | "addresses" | "address">

/** Whether everything to that address already travels inside a tunnel that encrypts. */
export function tunnelled(access: Reading, exposure: DbAccess["exposure"], address?: string) {
  if (exposure !== "private") return false
  const network = access.addresses?.find((one) => one.address === address)?.network
  return network === "tailnet" || network === "vpn"
}

/**
 * The warning for a port other machines reach, published at `exposure`; nothing
 * where it stays on this server, where what crosses it is encrypted, and where
 * the dashboard cannot say.
 */
export function plaintextWarning(
  access: Reading,
  exposure: DbAccess["exposure"],
  address = access.address,
): string | undefined {
  if (exposure !== "public" && exposure !== "allowlist" && exposure !== "private") return
  if (tunnelled(access, exposure, address)) return
  if (access.encryption === "none") {
    return "Not encrypted: what an application sends and receives can be read and changed on the way. Turn on TLS under Encryption in transit, where this server offers it."
  }
  if (access.encryption === "optional") {
    return "TLS is allowed, not required: an application whose string does not ask for it connects unencrypted."
  }
}
