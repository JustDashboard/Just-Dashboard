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
import { mockNetwork } from "../tests/browser/network-fixture"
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

const project = (page: Page) => mockProject(page, { showcase: true })
const proxy = (page: Page) => mockProxy(page, { included: true })
const database = (page: Page) => mockDatabases(page)

/** The pages `page-loads.ts` measures: every section's own, and the item pages opened most. */
export const PAGES: Measured[] = (
  [
    ["/", mockOverview],
    ["/metrics", mockHost],
    ["/processes", mockServices],
    ["/processes/services", mockServices],
    ["/processes/pm2", mockPM2],
    ["/processes/scheduled", mockServices],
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
    ["/network/dns", mockNetwork],
    ["/network/traffic", mockNetwork],
    ["/network/connections", mockNetwork],
    ["/proxy", mockProxyOverview],
    ["/proxy/sites", proxy],
    ["/proxy/certificates", proxy],
    ["/proxy/ports", proxy],
    ["/proxy/traffic", proxy],
    ["/security", mockLogins],
    ["/security/ssh", mockIntrusion],
    ["/security/intrusion", mockIntrusion],
    ["/security/logins", mockLogins],
    ["/backups", mockWorkbench],
    ["/packages", mockPackages],
    ["/system-users", mockSystemUsers],
    ["/audit", mockAudit],
  ] as [string, (page: Page) => Promise<unknown>][]
).map(([path, mock]) => ({ path, mock: (page) => mock(page) }))
