import type { PathEvidence } from "@/lib/network/investigator-types"

/**
 * Keep the finding on the row. A snapshot is not proof of a connection and
 * even a retained measurement only applies to that source at that time.
 * The owner's full wording, including unrecognised states, stays available.
 */
export function layerReading(item: PathEvidence): string {
  const fact = (label: string) => item.facts.find((row) => row.label === label)?.value
  if (item.state === "skipped") return "Skipped · publication unavailable"
  if (item.state === "unavailable") return "Could not read this layer"
  if (item.id === "external" && item.basis === "measured" && item.facts.length)
    return item.facts.length === 1
      ? item.facts[0].value
      : `${item.facts.length} retained measurements`
  switch (`${item.id}/${item.state}`) {
    case "publication/observed":
      return fact("Container port") ? `Container port ${fact("Container port")}` : item.summary
    case "listener/observed":
      return fact("Holder") && fact("Holder") !== "unknown"
        ? `Held by ${fact("Holder")}`
        : item.summary
    case "listener/absent":
      return "Binding absent from the socket list"
    case "dnat/observed":
      return fact("Translates to") ? `Forwards to ${fact("Translates to")}` : item.summary
    case "dnat/absent":
      return "No matching translation"
    case "dnat/mismatch":
      return "Target address mismatch"
    case "docker-user/empty":
      return "No operator rules"
    case "docker-user/rules_present":
      return "Operator rules not evaluated"
    case "firewall/docker_admits":
      return "Docker accepts before the firewall"
    case "firewall/docker_admits_unless_earlier":
      return "Earlier rules may block traffic"
    case "gateway/competing":
      return "Another forward uses this port"
    case "gateway/observed":
      return "No competing forward"
    case "proxy/none":
      return "No matching site or stream"
    case "proxy/modeled":
      return "Configured to forward traffic"
    case "provider/unknown":
      return "Upstream rules are not visible"
    case "external/unknown":
      return "No retained measurement"
    default:
      return item.summary || "No evidence returned"
  }
}
