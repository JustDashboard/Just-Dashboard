import { type Page } from "@playwright/test"
import { admin, json, mockNetwork } from "./network-fixture"
import type { PathRequest, PathResult } from "../../src/lib/network/investigator-types"

/**
 * Connection path: a container to ask from, and the evidence each question comes back with.
 */

export const id = "a".repeat(64)
export const evidence = (
  id: string,
  title: string,
  basis: "observed" | "modeled" | "measured" | "unknown",
  state: string,
  summary: string,
) => ({
  id,
  title,
  basis,
  state,
  summary,
  scope: "selected source",
  owner: "native owner",
  checkedAt: new Date().toISOString(),
  facts: [],
  limitations: [],
})

export function report(request: PathRequest): PathResult {
  return {
    request,
    scope: {
      vantage: request.sourceKind === "host" ? "dashboard_host" : "container_network_namespace",
      source: request.sourceKind === "host" ? "Dashboard host" : "web",
      sourceAddress:
        request.sourceAddress || (request.family === "inet" ? "192.0.2.3" : "2001:db8::3"),
      target: request.target,
      address: request.address || (request.family === "inet" ? "192.0.2.8" : "2001:db8::8"),
      family: request.family,
      protocol: request.protocol,
      port: request.port,
      limitations: ["Provider policy and remote service ownership remain unknown."],
    },
    startedAt: new Date().toISOString(),
    endedAt: new Date().toISOString(),
    addresses:
      request.family === "inet" ? ["192.0.2.8", "192.0.2.9"] : ["2001:db8::8", "2001:db8::9"],
    evidence: [
      evidence("dns", "DNS", "measured", "observed", "Native resolver answered this private name."),
      evidence("rules", "Policy rules", "observed", "observed", "Ordered native candidates."),
      evidence(
        "route",
        "Kernel route",
        "observed",
        "observed",
        "The kernel selected eth0; no connectivity is implied.",
      ),
      evidence(
        "firewall",
        "Firewall",
        "modeled",
        "modeled",
        "UFW OUT default models deny for this tuple.",
      ),
      evidence("nat", "NAT", "unknown", "unknown", "Foreign and provider NAT remain unknown."),
      evidence(
        "tunnel",
        "Tunnel / interface",
        "observed",
        "observed",
        "Native interface metadata identifies eth0.",
      ),
      evidence(
        "proxy",
        "Proxy",
        "unknown",
        "unknown",
        "Remote or foreign proxy configuration is unknown.",
      ),
      evidence(
        "owner",
        "Destination owner",
        "unknown",
        "unknown",
        "Remote ownership remains unknown.",
      ),
      evidence(
        "probe",
        "Connection measurement",
        request.measure ? "measured" : "unknown",
        request.measure ? "connected" : "not_requested",
        request.measure
          ? "TCP connected from this source at this time."
          : "No TCP connection was attempted.",
      ),
    ],
    comparison: request.measure
      ? "Host firewall adapter prediction: deny. Selected-source TCP measurement: connected. Unknown foreign/provider/application layers remain unknown."
      : "No connection measurement was requested.",
  }
}

export async function mockInvestigator(page: Page, readonly = false) {
  const calls: PathRequest[] = []
  await mockNetwork(page, [], {
    ...(readonly
      ? { session: { ...admin, capabilities: ["read"], user: { ...admin.user, role: "readonly" } } }
      : {}),
  })
  await page.route("**/api/v1/network/investigate/sources", (route) =>
    json(route, { containers: [{ id, name: "web" }] }),
  )
  await page.route("**/api/v1/network/investigate", (route) => {
    const request = route.request().postDataJSON() as PathRequest
    calls.push(request)
    return json(route, report(request))
  })
  return calls
}
