import { prefixRelation } from "@/components/network/tools/subnet-math"
import type { BlockEngine, BlockedEntry, BlocksView } from "@/lib/types"

/**
 * An address as the single-host prefix it blocks; a range as written. An
 * IPv4 address written in IPv6 (`::ffff:192.0.2.6`, as a dual-stack listener
 * reports a client) is the IPv4 address, as the server reads it: otherwise
 * the reader's own address was never "in" an IPv4 ban.
 */
export function asPrefix(value: string): string {
  const trimmed = value.trim()
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})(?:\/(\d{1,3}))?$/i.exec(trimmed)
  if (mapped) {
    const bits = mapped[2] === undefined ? 32 : Number(mapped[2]) - 96
    return `${mapped[1]}/${bits < 0 ? Number.NaN : bits}`
  }
  if (trimmed.includes("/")) return trimmed
  return `${trimmed}/${trimmed.includes(":") ? 128 : 32}`
}

/**
 * What already holds an address or a range someone is about to ban: the
 * entry for exactly it, and the broader blocks it sits inside. Input that is
 * not an address yet (half-typed) holds nothing.
 */
export function heldBy(
  value: string,
  view: BlocksView | undefined,
): { same?: BlockedEntry; inside: BlockedEntry[] } {
  const found: { same?: BlockedEntry; inside: BlockedEntry[] } = { inside: [] }
  if (!view || !value.trim()) return found
  const typed = asPrefix(value)
  for (const entry of view.entries) {
    let relation: string
    try {
      relation = prefixRelation(asPrefix(entry.value), typed).relation
    } catch {
      return { inside: [] }
    }
    if (relation === "same") found.same = entry
    else if (relation === "contains") found.inside.push(entry)
  }
  return found
}

const ENGINE_WORDS: Record<BlockEngine, string> = {
  fail2ban: "fail2ban",
  crowdsec: "CrowdSec",
  firewall: "the firewall",
}

/** One source as a short phrase: "fail2ban sshd", "CrowdSec #11", "firewall rule 3". */
export function sourceLabel(source: BlockedEntry["sources"][number]): string {
  switch (source.engine) {
    case "fail2ban":
      return `fail2ban ${source.ref}`
    case "crowdsec":
      return `CrowdSec #${source.ref}${source.community ? " (community)" : ""}`
    case "firewall":
      return `firewall rule ${source.ref}`
  }
}

/**
 * The sentence a ban dialog shows under its field: who already refuses this
 * address, so a second ban can be seen to add nothing — or nothing at all
 * when the address is new.
 */
export function heldSentence(value: string, view: BlocksView | undefined): string | undefined {
  const { same, inside } = heldBy(value, view)
  const parts: string[] = []
  if (same) parts.push(`already held by ${same.sources.map(sourceLabel).join(", ")}`)
  if (inside.length > 0)
    parts.push(
      `inside ${inside.map((entry) => `${entry.value} (${entry.engines.map((e) => ENGINE_WORDS[e]).join(", ")})`).join(", ")}`,
    )
  if (parts.length === 0) return undefined
  const sentence = parts.join(", and ")
  return `${value.trim()} is ${sentence}.`
}

/**
 * Whether an address or range takes in an address: the reader's own, which
 * the page marks wherever it is held and never offers to ban. Input that is
 * not an address yet (half-typed) covers nothing.
 */
export function covers(value: string, address: string): boolean {
  if (!value.trim() || !address.trim()) return false
  try {
    const { relation } = prefixRelation(asPrefix(value), asPrefix(address))
    return relation === "same" || relation === "contains"
  } catch {
    return false
  }
}

/** Whether a value is an address or a range a ban can take, IPv4 or IPv6. */
export function isBanValue(value: string): boolean {
  const typed = value.trim()
  if (!typed) return false
  try {
    return prefixRelation(asPrefix(typed), asPrefix(typed)).relation === "same"
  } catch {
    return false
  }
}
