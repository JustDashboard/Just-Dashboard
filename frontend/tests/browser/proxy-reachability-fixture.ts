import { type Page } from "@playwright/test"
import { json, mockProxy } from "./proxy-fixtures"

/**
 * A port Docker publishes and what can be said of reaching it from outside: an enrolled source's
 * measurement, and the path through its NAT layer by layer.
 */

export const now = new Date().toISOString()

const published = {
  protocol: "tcp",
  family: "ipv4",
  address: "0.0.0.0",
  port: 5432,
  pid: 1883700,
  ppid: 1755428,
  process: "docker-proxy",
  cmdline:
    "/usr/bin/docker-proxy -proto tcp -host-ip 0.0.0.0 -host-port 5432 -container-ip 10.0.0.2 -container-port 5432",
  user: "root",
  scope: "all",
  reach: "all",
  network: "all",
  exposed: true,
  level: "critical",
  pastFirewall: "docker",
  service: "PostgreSQL",
  danger: "A database answering the internet is found by scanners within hours.",
  container: { id: "0123456789ab", name: "shop-db", image: "postgres:16", published: true },
}

const external = (pending = false) => ({
  checkedAt: now,
  evidence: [
    {
      checkId: pending ? "c-new" : "c1",
      vantageId: "a",
      source: "Probe A",
      location: "Region A",
      placement: "external_host",
      port: 5432,
      family: "inet",
      tls: false,
      address: "203.0.113.9",
      local: false,
      status: pending ? "queued" : "completed",
      state: pending ? "unknown" : "connected",
      basis: pending ? "unknown" : "measured",
      at: now,
    },
  ],
  scopes: [
    {
      vantageId: "a",
      source: "Probe A",
      location: "Region A",
      placement: "external_host",
      scopeId: "service",
      target: "shop.example",
      addresses: ["203.0.113.9"],
      ports: [5432],
      families: ["inet"],
    },
  ],
})

const path = {
  request: {
    sourceKind: "external",
    containerId: "0123456789ab",
    family: "inet",
    protocol: "tcp",
    port: 5432,
    target: "",
    measure: false,
  },
  scope: {
    vantage: "published_port",
    source: "Outside this host",
    target: "shop-db",
    address: "10.0.0.2",
    family: "inet",
    protocol: "tcp",
    port: 5432,
    limitations: [
      "Provider firewalls, security groups, upstream NAT and load balancers are not visible to this dashboard.",
    ],
  },
  startedAt: now,
  endedAt: now,
  addresses: ["10.0.0.2"],
  comparison:
    "Docker NAT: observed. Forwarded-leg firewall prediction: unknown. Provider policy: unknown. External measurement: connected from Probe A.",
  evidence: [
    {
      id: "dnat",
      title: "Docker NAT",
      basis: "observed",
      state: "observed",
      scope: "nat table, DOCKER chain",
      owner: "Docker",
      ownerPath: "/docker",
      checkedAt: now,
      summary: "Docker's rule translates host port 5432 to 10.0.0.2:5432.",
      facts: [{ label: "Translates to", value: "10.0.0.2:5432" }],
      limitations: [],
    },
    {
      id: "docker-user",
      title: "DOCKER-USER",
      basis: "observed",
      state: "empty",
      scope: "filter table, DOCKER-USER chain",
      owner: "Operator rules",
      checkedAt: now,
      summary: "DOCKER-USER holds no rule of the operator's.",
      facts: [{ label: "FORWARD policy", value: "DROP" }],
      limitations: [],
    },
    {
      id: "provider",
      title: "Provider policy",
      basis: "unknown",
      state: "unknown",
      scope: "upstream of this host",
      owner: "Provider",
      checkedAt: now,
      summary: "No provider adapter is configured.",
      facts: [
        {
          label: "Public address on this host",
          value: "none — inbound traffic reaches it through a provider's translation",
        },
      ],
      limitations: [],
    },
  ],
}

export async function mockReachability(page: Page) {
  await mockProxy(page, { included: true })
  let pending = false
  const checks: unknown[] = []
  await page.route("**/api/v1/ports", (route) => json(route, [published]))
  await page.route("**/api/v1/ports/external", (route) => json(route, external(pending)))
  await page.route("**/api/v1/network/external/checks", (route) => {
    checks.push(route.request().postDataJSON())
    pending = true
    return json(route, { id: "c-new", status: "queued" })
  })
  await page.route("**/api/v1/docker/containers/0123456789ab/published/5432?**", (route) =>
    json(route, path),
  )
  return checks
}
