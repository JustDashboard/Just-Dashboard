import { dnsLiteralAddress } from "@/lib/network/dns-service-policy"
import type { NativeFamily, NativeIntent } from "@/lib/network/native-profile"

/**
 * A link's split DNS, as the native profile carries it. resolved keeps one
 * domain list per link, and networkd insists both enabled families carry the
 * same one, so the draft is link-level: servers split by family on the way
 * out, and each edited domain list goes to every enabled family.
 */
export type SplitDNSDraft = {
  servers: string
  /** Suffixes whose names go only to this link's servers, written without the `~`. */
  routing: string
  /** Suffixes appended to single-label names, which also route to this link. */
  search: string
  /** Use only these servers on the link, ignoring the ones DHCP or RA hand out. */
  exclusive: boolean
}

export type SplitDNSEdit = SplitDNSDraft & {
  generation: string
  initial: SplitDNSDraft
  conflicts: (keyof SplitDNSDraft)[]
}

const words = (text: string) => [...new Set(text.split(/[\s,]+/).filter(Boolean))]
const enabled = (family: NativeFamily) => family.method !== "disabled"

const label = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/

/** A DNS suffix: letters, digits and hyphens in labels of at most 63, 253 in all. */
export function splitDNSSuffix(value: string) {
  const name = value.toLowerCase().replace(/\.$/, "")
  return name.length > 0 && name.length <= 253 && name.split(".").every((part) => label.test(part))
}

export function splitDNSDraft(intent: NativeIntent): SplitDNSDraft {
  const families = [intent.ipv4, intent.ipv6].filter(enabled)
  const domains = [...new Set(families.flatMap((family) => family.domains))]
  return {
    servers: [...intent.ipv4.dns, ...intent.ipv6.dns].join("\n"),
    routing: domains
      .filter((d) => d.startsWith("~"))
      .map((d) => (d === "~." ? "." : d.slice(1)))
      .join("\n"),
    search: domains.filter((d) => !d.startsWith("~")).join("\n"),
    exclusive: families.length > 0 && families.every((f) => f.ignoreAutoDns),
  }
}

/** A new generation is the baseline for both Apply and Discard. A second
 * refresh cannot settle a conflict the operator hasn't answered yet. */
export function rebaseSplitDNS(
  intent: NativeIntent,
  generation: string,
  draft?: SplitDNSEdit,
): SplitDNSEdit {
  const initial = splitDNSDraft(intent)
  const conflicts: (keyof SplitDNSDraft)[] = []
  const merge = <K extends keyof SplitDNSDraft>(key: K): SplitDNSDraft[K] => {
    if (!draft || draft[key] === draft.initial[key]) return initial[key]
    if (
      draft[key] !== initial[key] &&
      (draft.initial[key] !== initial[key] || draft.conflicts.includes(key))
    )
      conflicts.push(key)
    return draft[key]
  }
  return {
    generation,
    initial,
    servers: merge("servers"),
    routing: merge("routing"),
    search: merge("search"),
    exclusive: merge("exclusive"),
    conflicts,
  }
}

/**
 * The full native intent with only DNS changed. Every other field — addresses,
 * methods, routes — is the profile's own, so the write cannot carry anything
 * this form did not show.
 */
export function splitDNSIntent(
  intent: NativeIntent,
  draft: SplitDNSDraft,
): { intent?: NativeIntent; error?: string } {
  const v4: string[] = []
  const v6: string[] = []
  for (const server of words(draft.servers)) {
    const ip = dnsLiteralAddress(server)
    if (!ip || ip.mapped)
      return {
        error: `${server} is not an IP address; a native profile takes servers as literals.`,
      }
    ;(ip.bytes.length === 4 ? v4 : v6).push(ip.canonical)
  }
  if (v4.length > 0 && !enabled(intent.ipv4))
    return { error: "IPv4 is disabled on this profile, so it cannot carry an IPv4 DNS server." }
  if (v6.length > 0 && !enabled(intent.ipv6))
    return { error: "IPv6 is disabled on this profile, so it cannot carry an IPv6 DNS server." }
  if (v4.length > 8 || v6.length > 8)
    return { error: "A native profile takes at most eight DNS servers per family." }
  const routing: string[] = []
  for (const suffix of words(draft.routing)) {
    if (suffix === "." || suffix === "~.") {
      routing.push("~.")
      continue
    }
    const bare = suffix.replace(/^~/, "").toLowerCase().replace(/\.$/, "")
    if (!splitDNSSuffix(bare)) return { error: `${suffix} is not a DNS suffix.` }
    routing.push(`~${bare}`)
  }
  const search: string[] = []
  for (const suffix of words(draft.search)) {
    const bare = suffix.toLowerCase().replace(/\.$/, "")
    if (!splitDNSSuffix(bare)) return { error: `${suffix} is not a DNS suffix.` }
    search.push(bare)
  }
  // The link-level fields can hide differences between the two native families.
  // Preserve each family's own lists and automatic DNS choice unless edited.
  const initial = splitDNSDraft(intent)
  const routingChanged = draft.routing !== initial.routing
  const searchChanged = draft.search !== initial.search
  const family = (current: NativeFamily, dns: string[]): NativeFamily => {
    if (!enabled(current)) return current
    let domains = current.domains
    if (routingChanged || searchChanged) {
      const routes = routingChanged ? routing : domains.filter((d) => d.startsWith("~"))
      const searches = searchChanged ? search : domains.filter((d) => !d.startsWith("~"))
      domains = [...new Set([...routes, ...searches])]
    }
    return {
      ...current,
      dns: draft.servers === initial.servers ? current.dns : dns,
      domains,
      ignoreAutoDns:
        draft.exclusive === initial.exclusive ? current.ignoreAutoDns : draft.exclusive,
    }
  }
  const ipv4 = family(intent.ipv4, v4)
  const ipv6 = family(intent.ipv6, v6)
  if (ipv4.domains.length > 16 || ipv6.domains.length > 16)
    return { error: "A native profile takes at most sixteen domains." }
  return { intent: { ipv4, ipv6 } }
}

/**
 * What resolved will do with the link once the profile carries the draft, in
 * the order an operator asks it: which names go here, and does this link still
 * answer everything else.
 */
export function splitDNSEffect(draft: SplitDNSDraft, device: string): string[] {
  const routing = words(draft.routing).map((d) => d.replace(/^~/, ""))
  const search = words(draft.search)
  const servers = words(draft.servers)
  const out: string[] = []
  const everything = routing.includes(".")
  const named = routing.filter((d) => d !== ".")
  if (servers.length === 0 && !draft.exclusive)
    out.push(`No server is set here, so ${device} keeps the servers DHCP or RA hand out.`)
  if (servers.length === 0 && draft.exclusive)
    out.push(`${device} will have no DNS server: names routed to it go unanswered.`)
  if (named.length > 0)
    out.push(
      `Names under ${named.join(", ")} go only to ${device}'s servers, never to the global upstreams.`,
    )
  if (search.length > 0)
    out.push(
      `Single-label names are tried under ${search.join(", ")}, and names under them also route to ${device}.`,
    )
  if (everything) out.push(`~. makes ${device} a default route for every name nothing else claims.`)
  else if (named.length > 0)
    out.push(
      `With routing-only domains and no ~., resolved's automatic rule stops using ${device} for names nothing claims, unless its manager sets the default route itself.`,
    )
  else out.push(`${device} stays a default route: names nothing claims may be asked here too.`)
  return out
}
