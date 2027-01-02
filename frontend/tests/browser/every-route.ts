import type { Page, Route } from "@playwright/test"
import { linked, mock as mockLink } from "./account-link-fixture"
import { mockKeys } from "./api-keys-fixture"
import { mockAudit } from "./audit-fixture"
import { mockBoards } from "./boards-fixture"
import { mockContainerPage, N8N } from "./container-page-fixture"
import { mockContainerExec } from "./container-shell-fixture"
import { mockDashboard } from "./dashboard-fixture"
import { mockExtensions } from "./database-extensions-fixture"
import { DATABASE_SURFACES } from "./database-fixture"
import { mockFleet } from "./database-fleet-fixture"
import { mockHome } from "./database-home-fixture"
import { copying, mockImports, record } from "./database-import-fixture"
import { mockLoadedDatabases } from "./database-loaded-fixture"
import { mockOperate } from "./database-operate-fixture"
import { mockOps } from "./database-performance-fixture"
import { mockPooling, ON as POOLED } from "./database-pooling-fixture"
import { mockSeed } from "./database-seed-fixture"
import { mockTLS, TLS_ON } from "./database-tls-fixture"
import { mockUpgrade, OFFERED } from "./database-upgrade-fixture"
import { mockNewProject, mockProject } from "./deploy-fixture"
import { mockGame } from "./deploy-game-fixture"
import { mockSections } from "./deploy-section-fixture"
import { mockNewStack, mockStackProject, mockStackSources } from "./deploy-stack-fixture"
import { currentDashboard } from "./current-dashboard"
import { mockEvents } from "./docker-events-fixture"
import { mockDockerHost } from "./docker-fixture"
import { mockImages } from "./docker-images-fixture"
import { mockNetworkPage } from "./docker-network-page-fixture"
import { mockNetworks } from "./docker-networks-fixture"
import { mockJobs } from "./docker-volume-page-fixture"
import { mockVolumeFiles } from "./docker-volume-files-fixture"
import { mockVolumes } from "./docker-volumes-fixture"
import { mockCarrying } from "./fixtures/proxy/stream-traffic"
import { home, mockFiles } from "./files-fixture"
import { mockPanel } from "./git-panel-fixture"
import { mockHost } from "./host-fixture"
import { mockLensLogs, PG } from "./logs-lens-fixture"
import { id as CAPTURE, mockCaptures } from "./network-captures-fixture"
import { overrides as dnsOverrides } from "./network-dns-fixture"
import { mockDNSServicePage } from "./network-dns-services-fixture"
import { report as driftReport } from "./network-drift-fixture"
import { mockGroups } from "./network-egress-fixture"
import { flowReport } from "./network-evidence-fixture"
import { mockNetwork } from "./network-fixture"
import { overrides as gatewayOverrides } from "./network-gateway-fixture"
import { mockInvestigator } from "./network-investigator-fixture"
import { mockRuns } from "./network-runs-fixture"
import { openTraffic } from "./network-traffic-page-fixture"
import { mockOnboarding } from "./onboarding-fixture"
import { mockOverview } from "./overview-fixture"
import { mockHost as mockPackages } from "./packages-fixture"
import { mockPM2 } from "./pm2-fixture"
import { mockHost as mockProcesses } from "./processes-fixture"
import { mockAlerts } from "./proxy-alerts-fixture"
import { mockCertificates } from "./proxy-certificate-fixture"
import {
  mockOverview as mockProxyOverview,
  mockProxy,
  mockShowcase,
  mockSitesPage,
} from "./proxy-fixtures"
import { mockReachability } from "./proxy-reachability-fixture"
import { mockRemoteDesktop, mockSession, OFFICE } from "./remote-desktop-fixture"
import { mockIntrusion } from "./security-intrusion-fixture"
import { mockLogins } from "./security-logins-fixture"
import { inventory } from "./server-migration-fixture"
import { mockServerMap } from "./server-map-fixture"
import { mockServices } from "./services-fixture"
import { mockStackDetail } from "./stack-detail-fixture"
import { mockStacks } from "./stacks-fixture"
import { mockSystemUsers } from "./system-users-fixture"
import { INCUS_ID, mockVMs } from "./vms-fixture"
import { mockWorkbench } from "./workbench-fixture"

/**
 * Every route of the app with the fixture its own spec opens it with. The
 * accessibility gate (`axe-gate.spec.ts`) reads each one, and
 * `scripts/page-weight.ts` weighs each one, so both walk the same pages.
 */

export type Mock = (page: Page) => Promise<unknown>

const now = new Date().toISOString()

const session = {
  authenticated: true,
  needsTotp: false,
  needsEnrollment: false,
  require2fa: false,
  capabilities: [
    "read",
    "service.control",
    "file.write",
    "terminal",
    "destructive",
    "system.admin",
  ],
  user: {
    id: 1,
    username: "operator",
    displayName: "Operator",
    avatarVersion: 0,
    role: "admin",
    totpEnabled: true,
    disabled: false,
    mustChangePassword: false,
    lastLoginAt: now,
    createdAt: now,
  },
}

async function json(route: Route, body: unknown) {
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
}

/**
 * A signed-in shell whose every other read answers an empty list: the pages
 * whose fixtures are their spec's own (the account, the list of boards, the
 * assistant) are read in their empty state. Only for a page that has one: a
 * page that asks for an object ends on the error screen instead, which the
 * gate refuses (`unread.ts`).
 */
async function mockShell(page: Page) {
  await page.routeWebSocket(/\/api\/v1\//, () => {})
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (path === "/auth/session") return json(route, session)
    if (path === "/dashboard/update") return json(route, currentDashboard("0.9.0"))
    if (path === "/docker/ping") return json(route, { available: true, serverVersion: "27.0.0" })
    return json(route, [])
  })
}

/** The sign-in page: the server says nobody is signed in. */
async function mockSignedOut(page: Page) {
  await page.route("**/api/v1/**", (route) =>
    json(route, { authenticated: false, needsTotp: false, needsEnrollment: false }),
  )
}

const SHOWCASE: Mock = (page) => mockProject(page, { showcase: true })
const NETWORK: Mock = (page) => mockNetwork(page)
const TRAFFIC: Mock = (page) => openTraffic(page)
const USERS: Mock = (page) => mockSystemUsers(page)
const PROXY: Mock = (page) => mockProxy(page, { included: true })
const STREAMS: Mock = async (page) => {
  await PROXY(page)
  await mockCarrying(page)
}
// The host whose sites have traffic, error logs and recorded changes.
const PROXY_BUSY: Mock = (page) => mockProxyOverview(page)
const DATABASE: Mock = (page) =>
  mockLoadedDatabases(page, { rows: { 1: { environment: "production", readOnly: true } } })
// What a protected connection does not offer is drawn on these: they are opened on one that may be changed.
const CHANGEABLE = { rows: { 1: { environment: "production" } } }
const DATABASE_HOME: Mock = (page) => mockHome(page, CHANGEABLE)
const OPERATE: Mock = (page) => mockOperate(page, CHANGEABLE)
const PERFORMANCE: Mock = (page) => mockOps(page, CHANGEABLE)

/**
 * Every route of the app, by the name its capture has in the analysis
 * (`data/coverage.json`): "/" is `overview`, a slash is `__`, a dynamic
 * segment its parameter's name, and `--` a second view of the same route.
 */
export const ROUTES: [name: string, url: string, mock: Mock][] = [
  ["overview", "/", (page) => mockOverview(page)],
  ["missing", "/this-page-does-not-exist", mockHost],
  ["login", "/login", mockSignedOut],
  ["welcome", "/welcome", (page) => mockOnboarding(page)],

  ["account", "/account", mockShell],
  ["account__keys", "/account/keys", (page) => mockKeys(page)],
  ["account__security", "/account/security", mockShell],
  ["account__sessions", "/account/sessions", mockShell],
  ["account__users", "/account/users", mockShell],
  ["account__workspace", "/account/workspace", mockShell],
  ["assistant", "/assistant", mockShell],
  ["assistant--settings", "/assistant?view=settings", mockShell],
  ["audit", "/audit", (page) => mockAudit(page)],
  ["backups", "/backups", (page) => mockWorkbench(page)],
  ["backups__job", "/backups/1", (page) => mockWorkbench(page)],
  ["backups__job__edit", "/backups/1/edit", (page) => mockWorkbench(page)],
  ["backups__import", "/backups/import", (page) => mockWorkbench(page)],
  ["backups__new", "/backups/new", (page) => mockWorkbench(page)],
  ["backups__new--where", "/backups/new?resource=proxy%3Acaddy&step=where", mockWorkbench],
  ["backups__new--when", "/backups/new?resource=proxy%3Acaddy&step=when", mockWorkbench],
  ["dashboard", "/dashboard", (page) => mockDashboard(page)],
  [
    "dashboard__features",
    "/dashboard/features",
    (page) => mockOnboarding(page, { needsOnboarding: false }),
  ],
  ["dashboard__migration", "/dashboard/migration", (page) => inventory(page)],
  ["dashboard__configuration", "/dashboard/configuration", (page) => mockDashboard(page)],
  ["dashboard__hub", "/dashboard/hub", mockShell],
  ["dashboard__link", "/dashboard/link", (page) => mockLink(page, linked("operate"))],
  ["dashboard__operations", "/dashboard/operations", mockShell],
  ["dashboard__recovery", "/dashboard/recovery", mockShell],
  ["excalidraw", "/excalidraw", mockShell],
  ["excalidraw__id", "/excalidraw/1", (page) => mockBoards(page)],
  ["files", `/files?path=${encodeURIComponent(home)}`, (page) => mockFiles(page)],
  [
    "files__editor",
    `/files/editor?path=${encodeURIComponent(`${home}/notes.md`)}`,
    (page) => mockFiles(page),
  ],
  ["git", "/git?repo=%2Fsrv%2Fjust-dashboard", (page) => mockPanel(page)],
  ["logs", `/logs?source=${encodeURIComponent(PG)}`, (page) => mockLensLogs(page)],
  ["logs--insights", `/logs?source=${encodeURIComponent(PG)}&mode=insights`, mockLensLogs],
  ["map", "/map", (page) => mockServerMap(page)],
  ["metrics", "/metrics", mockHost],
  ["metrics__alerts", "/metrics/alerts", mockHost],
  ["terminal", "/terminal", (page) => mockWorkbench(page, "files")],

  ["databases", "/databases", (page) => mockFleet(page)],
  ["databases__map", "/databases/map", (page) => mockFleet(page)],
  ["databases__new", "/databases/new", (page) => mockFleet(page)],
  ...(
    [
      ["databases__id", "/databases/1", DATABASE_HOME],
      ["databases__id__missing", "/databases/1/nowhere-at-all"],
      ["databases__id__access", "/databases/1/access", OPERATE],
      ["databases__id__access__account", "/databases/1/access/app", OPERATE],
      ["databases__id__alerts", "/databases/1/alerts"],
      ["databases__id__assistant", "/databases/1/assistant"],
      ["databases__id__backups", "/databases/1/backups", OPERATE],
      ["databases__id__data", "/databases/1/data?schema=public&table=orders"],
      ["databases__id__diagram", "/databases/1/diagram?schema=public"],
      ["databases__id__generate", "/databases/1/generate", (page) => mockSeed(page, CHANGEABLE)],
      ["databases__id__import", "/databases/1/import", (page) => mockImports(page, CHANGEABLE)],
      [
        "databases__id__import--copying",
        "/databases/1/import?import=7",
        (page) => mockImports(page, { ...CHANGEABLE, imports: [record()], live: { 7: copying() } }),
      ],
      ["databases__id__logs", "/databases/1/logs?view=queries"],
      ["databases__id__performance", "/databases/1/performance", PERFORMANCE],
      [
        "databases__id__performance--statements",
        "/databases/1/performance?view=statements",
        PERFORMANCE,
      ],
      [
        "databases__id__performance__sessions__pid",
        "/databases/1/performance/sessions/52",
        PERFORMANCE,
      ],
      [
        "databases__id__performance__statements__key",
        "/databases/1/performance/statements/s2",
        PERFORMANCE,
      ],
      [
        "databases__id__performance__tables__name",
        "/databases/1/performance/tables/public.orders",
        PERFORMANCE,
      ],
      ["databases__id__query", "/databases/1/query"],
      ["databases__id__schema", "/databases/1/schema?schema=public&table=orders"],
      ["databases__id__search", "/databases/1/search?q=pro"],
      ["databases__id__settings", "/databases/1/settings", OPERATE],
      ["databases__id__settings__danger", "/databases/1/settings/danger", OPERATE],
      [
        "databases__id__settings__extensions",
        "/databases/1/settings/extensions",
        (page) => mockExtensions(page, CHANGEABLE),
      ],
      [
        "databases__id__settings__network",
        "/databases/1/settings/network",
        async (page) => {
          await mockTLS(page, { ...CHANGEABLE, state: { 1: TLS_ON } })
          await page.route("**/api/v1/databases/1/pooler", (route) => json(route, POOLED))
        },
      ],
      ["databases__id__settings__parameters", "/databases/1/settings/parameters", OPERATE],
      [
        "databases__id__settings__pooling",
        "/databases/1/settings/pooling",
        (page) => mockPooling(page, { ...CHANGEABLE, pooler: POOLED }),
      ],
      ["databases__id__settings__resources", "/databases/1/settings/resources", OPERATE],
      [
        "databases__id__settings__version",
        "/databases/1/settings/version",
        (page) => mockUpgrade(page, { "GET /databases/1/upgrade": OFFERED }, CHANGEABLE),
      ],
    ] as [name: string, url: string, mock?: Mock][]
  ).map(([name, url, mock = DATABASE]): [string, string, Mock] => [name, url, mock]),
  // The other engines' pages the design-system walk opens (a document store,
  // a key-value store, an account list), and a database that is not there.
  ...DATABASE_SURFACES.filter((path) => /^\/databases\/(?!1\b)\d+/.test(path)).map(
    (path): [string, string, Mock] => [
      path.slice(1).replaceAll("/", "__"),
      path,
      path === "/databases/4" ? DATABASE_HOME : DATABASE,
    ],
  ),

  ["deploy", "/deploy", SHOWCASE],
  ["deploy__id", "/deploy/7", SHOWCASE],
  [
    "deploy__id__assistant",
    "/deploy/7/assistant",
    async (page) => {
      await SHOWCASE(page)
      await page.route("**/api/v1/assistant", (route) =>
        json(route, { configured: false, keySet: false, models: [], presets: [], profiles: [] }),
      )
    },
  ],
  [
    "deploy__id__console",
    "/deploy/7/console",
    async (page) => {
      await SHOWCASE(page)
      await mockContainerExec(page)
    },
  ],
  ["deploy__id__deployments", "/deploy/7/deployments", SHOWCASE],
  [
    "deploy__id__deployments__compare",
    "/deploy/7/deployments/compare?environment=12&from=19&to=20",
    (page) => mockProject(page),
  ],
  ["deploy__id__game-settings", "/deploy/7/game-settings", mockGame],
  ["deploy__id__logs", "/deploy/7/logs", SHOWCASE],
  ["deploy__id__logs--insights", "/deploy/7/logs?view=insights", SHOWCASE],
  ["deploy__id__players", "/deploy/7/players", mockGame],
  ["deploy__id__runs__run", "/deploy/7/runs/84", SHOWCASE],
  ["deploy__id__runtime", "/deploy/7/runtime", SHOWCASE],
  ["deploy__id__settings", "/deploy/7/settings", SHOWCASE],
  ...[
    "general",
    "build",
    "runtime",
    "domains",
    "variables",
    "databases",
    "storage",
    "automation",
    "danger",
  ].map((tab): [string, string, Mock] => [
    `deploy__id__settings__${tab}`,
    `/deploy/7/settings/${tab}`,
    SHOWCASE,
  ]),
  ["deploy__id__stack", "/deploy/7/stack", (page) => mockStackProject(page)],
  [
    "deploy__id__stack__sources",
    "/deploy/7/stack/sources?definition=torznab",
    async (page) => {
      await mockStackProject(page)
      await mockStackSources(page)
    },
  ],
  ["deploy__credentials", "/deploy/credentials", SHOWCASE],
  ["deploy__drains", "/deploy/drains", (page) => mockSections(page)],
  ["deploy__new", "/deploy/new", (page) => mockNewProject(page)],
  ["deploy__new--template", "/deploy/new?source=template", (page) => mockNewProject(page)],
  ["deploy__new--stack", "/deploy/new?source=stack", (page) => mockNewStack(page)],
  ["deploy__notifications", "/deploy/notifications", SHOWCASE],
  ["deploy__secret-stores", "/deploy/secret-stores", (page) => mockSections(page)],
  ["deploy__templates", "/deploy/templates", (page) => mockSections(page)],
  ["deploy__variables", "/deploy/variables", (page) => mockSections(page)],

  ["docker", "/docker", (page) => mockDockerHost(page)],
  ["docker__containers", "/docker/containers", (page) => mockDockerHost(page)],
  ["docker__containers__id", `/docker/containers/${N8N}?tab=overview`, mockContainerPage],
  ["docker__events", "/docker/events", (page) => mockEvents(page)],
  ["docker__images", "/docker/images", (page) => mockImages(page)],
  ["docker__images__id", `/docker/images/${"a1".repeat(32)}`, (page) => mockImages(page)],
  ["docker__networks", "/docker/networks", (page) => mockNetworks(page)],
  ["docker__networks__name", "/docker/networks/shop_backend", (page) => mockNetworkPage(page)],
  ["docker__stacks", "/docker/stacks", (page) => mockStacks(page)],
  ["docker__stacks__name", "/docker/stacks/shop", (page) => mockStackDetail(page)],
  ["docker__volumes", "/docker/volumes", (page) => mockVolumes(page)],
  [
    "docker__volumes__name",
    "/docker/volumes/shop_uploads",
    async (page) => {
      await mockVolumes(page)
      await mockJobs(page)
      await mockVolumeFiles(page)
    },
  ],

  ["network", "/network", NETWORK],
  ["network__captures", "/network/captures", (page) => mockCaptures(page)],
  ["network__captures__id", `/network/captures/${CAPTURE}`, (page) => mockCaptures(page)],
  ["network__connections", "/network/connections", TRAFFIC],
  ["network__connections__address", "/network/connections/198.51.100.23", TRAFFIC],
  ["network__dns", "/network/dns", (page) => mockNetwork(page, [], { overrides: dnsOverrides })],
  ["network__dns__services", "/network/dns/services", (page) => mockDNSServicePage(page)],
  [
    "network__dns__services__id",
    "/network/dns/services/dns-fixture",
    (page) => mockDNSServicePage(page),
  ],
  [
    "network__drift",
    "/network/drift",
    (page) => mockNetwork(page, [], { overrides: { "/network/drift": driftReport } }),
  ],
  ["network__egress", "/network/egress", (page) => mockGroups(page)],
  ["network__egress__name", "/network/egress/providers", (page) => mockGroups(page)],
  ["network__external", "/network/external", NETWORK],
  ["network__firewall", "/network/firewall", NETWORK],
  [
    "network__flows",
    "/network/flows",
    (page) => mockNetwork(page, [], { overrides: { "/network/flows/": flowReport } }),
  ],
  [
    "network__gateway",
    "/network/gateway",
    (page) => mockNetwork(page, [], { overrides: gatewayOverrides }),
  ],
  ["network__interfaces", "/network/interfaces", NETWORK],
  ["network__interfaces__name", "/network/interfaces/ens3", NETWORK],
  ["network__investigate", "/network/investigate", (page) => mockInvestigator(page)],
  ["network__ipam", "/network/ipam", NETWORK],
  [
    "network__protection",
    "/network/protection",
    (page) => mockNetwork(page, [], { overrides: gatewayOverrides }),
  ],
  ["network__routing", "/network/routing", NETWORK],
  ["network__runs", "/network/runs", (page) => mockRuns(page)],
  ["network__runs__id", "/network/runs/baseline", (page) => mockRuns(page)],
  ["network__tools", "/network/tools?tool=ping&target=192.0.2.9", NETWORK],
  ["network__traffic", "/network/traffic", TRAFFIC],
  ["network__traffic--ebpf", "/network/traffic?tab=ebpf", TRAFFIC],
  ["network__traffic__containers__name", "/network/traffic/containers/registry", TRAFFIC],
  ["network__traffic__ebpf__id", "/network/traffic/ebpf/9101?type=cgroup_skb", TRAFFIC],
  ["network__vpn", "/network/vpn", NETWORK],
  ["network__vpn__tunnel", "/network/vpn/wg0", NETWORK],

  ["packages", "/packages", (page) => mockPackages(page)],
  ["packages__name", "/packages/nginx", (page) => mockPackages(page)],
  ["processes", "/processes", mockProcesses],
  ["processes__pid", "/processes/4021", mockProcesses],
  ["processes__pm2", "/processes/pm2", (page) => mockPM2(page)],
  ["processes__pm2__app", "/processes/pm2/api", (page) => mockPM2(page)],
  ["processes__scheduled", "/processes/scheduled", mockProcesses],
  ["processes__services", "/processes/services", (page) => mockServices(page)],
  [
    "processes__services__unit",
    "/processes/services/postgresql.service",
    (page) => mockServices(page),
  ],

  ["proxy", "/proxy", PROXY_BUSY],
  ["proxy__alerts", "/proxy/alerts", (page) => mockAlerts(page)],
  ["proxy__certificates", "/proxy/certificates", PROXY],
  [
    "proxy__certificates__name",
    "/proxy/certificates/app.example.com",
    async (page) => {
      await PROXY(page)
      await mockCertificates(page)
    },
  ],
  ["proxy__config", "/proxy/config", PROXY],
  ["proxy__ports", "/proxy/ports", PROXY],
  ["proxy__ports__port", "/proxy/ports/tcp-5432", (page) => mockReachability(page)],
  ["proxy__new", "/proxy/new", (page) => mockShowcase(page)],
  ["proxy__sites", "/proxy/sites", (page) => mockSitesPage(page)],
  ["proxy__sites__name", "/proxy/sites/app.example.com", (page) => mockShowcase(page)],
  ["proxy__streams", "/proxy/streams", STREAMS],
  ["proxy__streams__name", "/proxy/streams/postgres-replica", STREAMS],
  ["proxy__tls", "/proxy/tls", (page) => mockShowcase(page)],
  ["proxy__traffic", "/proxy/traffic", PROXY_BUSY],
  ["proxy__traffic--errors", "/proxy/traffic?tab=errors", PROXY_BUSY],
  ["proxy__tunnel", "/proxy/tunnel", PROXY],

  ["remote-desktop", "/remote-desktop", (page) => mockRemoteDesktop(page)],
  [
    "remote-desktop__id",
    `/remote-desktop/${OFFICE}`,
    async (page) => {
      await mockRemoteDesktop(page)
      await mockSession(page)
    },
  ],
  ["remote-desktop__new", "/remote-desktop/new", (page) => mockRemoteDesktop(page)],

  ["security", "/security", (page) => mockLogins(page)],
  ["security__intrusion", "/security/intrusion", (page) => mockIntrusion(page)],
  ["security__intrusion__jails__jail", "/security/intrusion/jails/sshd", mockIntrusion],
  ["security__logins", "/security/logins", (page) => mockLogins(page)],
  ["security__ssh", "/security/ssh", (page) => mockLogins(page)],

  ["system-users", "/system-users", USERS],
  ["system-users__defaults", "/system-users/defaults", USERS],
  ["system-users__groups", "/system-users/groups", USERS],
  ["system-users__groups__name", "/system-users/groups/developers", USERS],
  ["system-users__new", "/system-users/new", USERS],
  ["system-users__user__name", "/system-users/user/deploy", USERS],

  ["vms", "/vms", mockVMs],
  ["vms--providers", "/vms?tab=providers", mockVMs],
  ["vms__provider", "/vms/incus", mockVMs],
  ["vms__provider--setup", "/vms/gce", mockVMs],
  ["vms__provider__id", `/vms/incus/${INCUS_ID}`, mockVMs],
  ["vms__provider__id--console", `/vms/incus/${INCUS_ID}?tab=console`, mockVMs],
  ["vms__new", "/vms/new", mockVMs],
]
