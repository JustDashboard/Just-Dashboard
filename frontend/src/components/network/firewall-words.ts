import type { FirewallRule, FirewallStatus } from "@/lib/types"
import { isAnywhere, isInbound } from "@/components/network/firewall-reading"

/**
 * What the Firewall page says about a backend, a rule and a recorded change
 * in a few words or a mark, apart from React so it is tested in `bun test
 * src`. `firewall-reading.ts` reads the rules; this names what was read.
 */

/**
 * The firewall as the product it is. None of the four backends has a mark
 * this tree may carry (firewalld's own icon is GPL artwork, which cannot be
 * given on the terms a contribution here is), and each is a front end to
 * netfilter, the kernel's packet filter, so each is drawn as the engine it
 * drives, the way the Drift page draws the nftables files. Nothing is drawn
 * for a backend this does not know.
 */
export function firewallProduct(backend: string | undefined) {
  switch (backend) {
    case "ufw":
    case "firewalld":
    case "iptables":
    case "nftables":
      return "netfilter"
  }
  return undefined
}

/** A rule's action as a word: the backends spell the same four in capitals. */
export function actionWord(action: string) {
  return action.charAt(0).toUpperCase() + action.slice(1).toLowerCase()
}

/** Keep a backend's other chains by name instead of guessing which way a rule runs. */
export function ruleDirection(rule: FirewallRule) {
  if (isInbound(rule)) return "Inbound"
  const direction = rule.direction?.toUpperCase()
  if (direction === "OUT" || direction === "OUTPUT") return "Outbound"
  if (direction === "FWD" || direction === "FORWARD") return "Forwarded"
  return rule.direction
}

/**
 * The ports a rule rate-limits, under the key `openings` folds them by: ufw's
 * LIMIT is the one action of the three backends that admits and counts.
 */
export function limitedKeys(status: Pick<FirewallStatus, "rules">) {
  const keys = new Set<string>()
  for (const rule of status.rules) {
    if (rule.ipv6 || !isInbound(rule) || rule.action.toUpperCase() !== "LIMIT") continue
    keys.add(rule.port || rule.service || rule.to || "any")
  }
  return keys
}

/** A recorded rule as the few words a line has room for: "allow 51820/udp from 10.0.0.0/8". */
export function ruleWords(rule: Record<string, unknown> | undefined) {
  if (!rule) return ""
  const word = (key: string) => (typeof rule[key] === "string" ? (rule[key] as string) : "")
  const port = word("port")
  const from = word("from")
  return [
    word("action"),
    port ? `${port}${word("protocol") ? `/${word("protocol")}` : ""}` : word("to"),
    from && !isAnywhere(from) ? `from ${from}` : "",
  ]
    .filter(Boolean)
    .join(" ")
}
