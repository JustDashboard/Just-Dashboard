import type { Page } from "@playwright/test"
import { mockAudit } from "../tests/browser/audit-fixture"
import { mockContainerPage, N8N } from "../tests/browser/container-page-fixture"
import { mockDatabases } from "../tests/browser/database-fixture"
import { mockFleet } from "../tests/browser/database-fleet-fixture"
import { mockProject } from "../tests/browser/deploy-fixture"
import { mockSections } from "../tests/browser/deploy-section-fixture"
import { mockDockerHost } from "../tests/browser/docker-fixture"
import { mockEvents } from "../tests/browser/docker-events-fixture"
import { mockImages } from "../tests/browser/docker-images-fixture"
import { mockNetworks } from "../tests/browser/docker-networks-fixture"
import { mockVolumes } from "../tests/browser/docker-volumes-fixture"
import { mockContextFiles } from "../tests/browser/files-context-fixture"
import { mockGitHubPage } from "../tests/browser/github-fixture"
import { mockGitHubRepo } from "../tests/browser/github-repo-fixture"
import { mockHost } from "../tests/browser/host-fixture"
import { overrides as dnsReadings } from "../tests/browser/network-dns-fixture"
import { mockNetwork } from "../tests/browser/network-fixture"
import { openTraffic } from "../tests/browser/network-traffic-page-fixture"
import { mockOverview } from "../tests/browser/overview-fixture"
import { mockHost as mockPackages } from "../tests/browser/packages-fixture"
import { mockPM2 } from "../tests/browser/pm2-fixture"
import { mockOverview as mockProxyOverview, mockProxy } from "../tests/browser/proxy-fixtures"
import { mockRemoteDesktop } from "../tests/browser/remote-desktop-fixture"
import { mockIntrusion } from "../tests/browser/security-intrusion-fixture"
import { mockLogins } from "../tests/browser/security-logins-fixture"
import { mockServerMap } from "../tests/browser/server-map-fixture"
import { mockServices } from "../tests/browser/services-fixture"
import { mockStackDetail } from "../tests/browser/stack-detail-fixture"
import { mockStacks } from "../tests/browser/stacks-fixture"
import { mockSystemUsers } from "../tests/browser/system-users-fixture"
import { mockVMs } from "../tests/browser/vms-fixture"
import { mockWorkbench } from "../tests/browser/workbench-fixture"

export type Measured = { path: string; mock: (page: Page) => Promise<unknown> }

/**
 * Answers a fixture leaves out. A read that only ever fails has no last answer, so its page
 * waits anew each time it is opened, which says nothing about how it opens on a real server.
 */
async function answered(page: Page, answers: Record<string, unknown>) {
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    return route.request().method() === "GET" && path in answers
      ? route.fulfill({ json: answers[path] })
      : route.fallback()
  })
}

const project = async (page: Page) => {
  await mockProject(page, { showcase: true })
  await answered(page, {
    "/deploy/templates": [],
    "/deploy/7/environments": [
      {
        id: 12,
        name: "Production",
        slug: "production",
        kind: "production",
        desiredRevision: 3,
        createdAt: "2026-08-01T00:00:00Z",
      },
    ],
  })
}
const proxy = (page: Page) => mockProxy(page, { included: true })
const database = async (page: Page) => {
  await mockDatabases(page)
  await answered(page, {
    "/databases/1/backups": { dir: "/var/backups/databases", files: [], options: {} },
    "/databases/1/consumers": { nodes: [], edges: [], checkedAt: "2026-08-01T00:00:00Z" },
    "/databases/1/statements": {
      statements: [],
      supported: true,
      totalMs: 0,
      sort: "total",
      resettable: false,
    },
    "/databases/1/tablestats": { supported: true, schema: "", tables: [], truncated: false },
    "/databases/1/activity": {
      supported: true,
      sessions: [
        { pid: "4101", user: "shop", state: "active", status: "active", seconds: 2, client: "api" },
        { pid: "4102", user: "shop", state: "idle", status: "idle", seconds: 0, client: "worker" },
      ],
    },
  })
}
// Without its own readings the page is handed an empty list, and draws its error page.
const dns = (page: Page) => mockNetwork(page, [], { overrides: dnsReadings })
const scheduled = async (page: Page) => {
  await mockHost(page)
  await answered(page, {
    "/cron/users": ["root"],
    "/cron/system": [],
    "/cron/user/root": {
      user: "root",
      source: "crontab -u root",
      raw: "",
      jobs: [],
      env: [],
      comments: [],
    },
    "/systemd/timers": { available: true, timers: [] },
    "/logs/sources": { sources: [], units: [], roots: [], missing: {} },
  })
}

/** The page the counts leave to and come back from, which most fixtures do not know. */
const SESSIONS = [
  {
    id: "1",
    userId: 1,
    twoFactorPassed: true,
    current: true,
    ip: "198.51.100.7",
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36",
    createdAt: "2026-08-01T00:00:00Z",
    lastSeenAt: "2026-08-01T00:00:00Z",
    expiresAt: "2026-09-01T00:00:00Z",
  },
]

/** The pages `page-loads.ts` measures: every section's own, and the item pages opened most. */
export const PAGES: Measured[] = (
  [
    ["/", mockOverview],
    ["/metrics", mockHost],
    ["/processes", mockServices],
    ["/processes/services", mockServices],
    ["/processes/pm2", mockPM2],
    ["/processes/scheduled", scheduled],
    ["/logs", mockServices],
    ["/map", mockServerMap],
    ["/deploy", project],
    ["/deploy/templates", project],
    ["/deploy/credentials", project],
    ["/deploy/notifications", project],
    ["/deploy/drains", mockSections],
    ["/deploy/7", project],
    ["/deploy/7/deployments", project],
    ["/deploy/7/logs", project],
    ["/deploy/7/runtime", project],
    ["/deploy/7/settings/general", project],
    ["/deploy/7/settings/domains", project],
    ["/docker", mockDockerHost],
    ["/docker/containers", mockDockerHost],
    [`/docker/containers/${N8N}`, mockContainerPage],
    ["/docker/stacks", mockStacks],
    ["/docker/stacks/shop", mockStackDetail],
    ["/docker/images", mockImages],
    ["/docker/volumes", mockVolumes],
    ["/docker/volumes/minio-data", mockVolumes],
    ["/docker/networks", mockNetworks],
    ["/docker/events", mockEvents],
    ["/vms", mockVMs],
    ["/databases", mockFleet],
    ["/databases/1", database],
    ["/databases/1/data", database],
    ["/databases/1/performance", database],
    ["/databases/1/settings", database],
    ["/git", mockWorkbench],
    ["/github", mockGitHubPage],
    ["/github/northwind/api?account=1", mockGitHubRepo],
    ["/files", mockContextFiles],
    ["/remote-desktop", mockRemoteDesktop],
    ["/network", mockNetwork],
    ["/network/interfaces", mockNetwork],
    ["/network/routing", mockNetwork],
    ["/network/firewall", mockNetwork],
    ["/network/vpn", mockNetwork],
    ["/network/dns", dns],
    ["/network/traffic", openTraffic],
    ["/network/connections", mockNetwork],
    ["/proxy", mockProxyOverview],
    ["/proxy/sites", proxy],
    ["/proxy/certificates", proxy],
    ["/proxy/ports", proxy],
    ["/proxy/traffic", mockProxyOverview],
    ["/security", mockLogins],
    ["/security/ssh", mockIntrusion],
    ["/security/intrusion", mockIntrusion],
    ["/security/logins", mockLogins],
    ["/backups", mockWorkbench],
    ["/packages", mockPackages],
    ["/system-users", mockSystemUsers],
    ["/audit", mockAudit],
  ] as [string, (page: Page) => Promise<unknown>][]
).map(([path, mock]) => ({
  path,
  mock: async (page) => {
    await mock(page)
    await answered(page, { "/account/sessions": SESSIONS })
  },
}))
