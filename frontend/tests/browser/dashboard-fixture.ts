import { type Page, type Route } from "@playwright/test"

/**
 * What the dashboard's own pages read, answered for a release with an update waiting: its version
 * and history, its configuration with a past restart, and what an uninstall would take.
 */

export const now = new Date().toISOString()
export const earlier = new Date(Date.now() - 40_000).toISOString()

export const user = {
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
    role: "admin",
    totpEnabled: true,
    disabled: false,
    mustChangePassword: false,
    lastLoginAt: now,
    createdAt: now,
  },
}

export const dir = "/opt/just-dashboard"

export const update = {
  version: "0.6.7",
  latest: "0.7.0",
  available: true,
  releases: [
    {
      version: "0.7.0",
      date: "2026-09-10",
      title: "Give the dashboard pages the design system",
      summary: "The panel's own pages read like the host overview.",
      changes: [
        { kind: "added", text: "Configuration is edited from the browser" },
        {
          kind: "fixed",
          text: "The transcript follows the restart it describes",
          detail: "A reload during the restart used to lose it.",
        },
        { kind: "security", text: "The allowlist runs before the login page" },
      ],
      breaking: true,
      breakingNote: "The compose file gains a service; run the installer once after updating.",
    },
  ],
  history: [
    {
      version: "0.6.7",
      date: "2026-08-30",
      title: "Flatten the surfaces",
      changes: [
        { kind: "changed", text: "Nothing lifts" },
        { kind: "removed", text: "The badge" },
      ],
    },
    {
      version: "0.6.6",
      date: "2026-08-01",
      title: "Deployments",
      changes: [{ kind: "added", text: "Automatic Git deployments" }],
    },
  ],
  breaking: true,
  tagged: true,
  check: {
    enabled: true,
    checkedAt: earlier,
    repo: "operator/just-dashboard",
    ref: "main",
    tagsOnly: true,
  },
  install: { supported: true, dir, compose: `${dir}/docker-compose.yml`, dirty: ["M Caddyfile"] },
}

export const settings = {
  site: "atlas.tail1234.ts.net",
  bind: "100.64.0.7",
  tls: "tailscale",
  port: 8443,
  frontendPort: 3000,
  backendPort: 8080,
  allowedCidrs: "100.64.0.0/10,127.0.0.1/32",
  terminalEnabled: true,
  require2fa: true,
  sessionTtl: "12h",
  idleTtl: "60m",
  updateCheck: true,
}

export const config = {
  supported: true,
  dir,
  compose: `${dir}/docker-compose.yml`,
  envPath: `${dir}/.env`,
  settings,
  endpoint: "https://atlas.tail1234.ts.net:8443",
  tailscale: {
    available: true,
    running: true,
    hostname: "atlas.tail1234.ts.net",
    ip4: "100.64.0.7",
    httpsEnabled: true,
  },
  certificate: { issued: true },
  drift: [{ key: "JD_PORT", label: "Dashboard port", from: "8443", to: "9443" }],
  run: {
    id: "run-1",
    status: "success",
    phase: "finished",
    action: "apply",
    changes: [{ key: "JD_SITE", label: "Address", from: "localhost", to: "atlas.tail1234.ts.net" }],
    dir,
    compose: `${dir}/docker-compose.yml`,
    image: "just-dashboard:0.6.7",
    container: "jd-config",
    actor: "operator",
    startedAt: earlier,
    updatedAt: now,
    finishedAt: now,
  },
  // The end of the file, as the report carries it; the console reads the
  // whole of it from /dashboard/config/log.
  log: "… earlier output trimmed …\n Container jd-backend-1 Recreated\n Container jd-backend-1 Healthy\n",
}

const wholeLog = [
  "Applying Just Dashboard requested by operator",
  "stack: /opt/just-dashboard (docker-compose.yml)",
  "",
  "$ docker compose -f docker-compose.yml up -d --remove-orphans --wait",
  " Container jd-backend-1 Recreate",
  " Container jd-backend-1 Recreated",
  " Container jd-backend-1 Healthy",
  "",
].join("\n")

export async function json(route: Route, body: unknown) {
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
}

export const phrase = "atlas"

const uninstallPlan = {
  phrase,
  dir,
  envPath: `${dir}/.env`,
  data: { path: "/var/lib/just-dashboard", files: 412, bytes: 48_000_000 },
  backups: { path: "/var/backups/just-dashboard", files: 6, bytes: 900_000_000 },
  deployments: {
    projects: 2,
    containers: [
      { id: "c1", name: "jd-e1-r3" },
      { id: "c2", name: "jd-e2-web-1" },
    ],
    routes: [{ id: "just-dashboard-env-1", name: "just-dashboard-env-1" }],
    networks: [{ id: "n1", name: "jd-e2_default" }],
    volumes: [{ id: "uploads", name: "uploads-1a2b" }],
    paths: [],
    images: [{ id: "i1", name: "just-dashboard/deployment-1:run-3" }],
    ingress: { id: "c3", name: "just-dashboard-ingress" },
  },
  durableLog: "/var/log/just-dashboard-uninstall.log",
}

export const uninstallRun = {
  id: "20261012T120000Z",
  status: "running",
  phase: "pausing",
  mode: "keep",
  deleteBackups: false,
  dir,
  compose: "docker-compose.yml",
  project: "just-dashboard",
  image: "just-dashboard-backend:latest",
  envPath: `${dir}/.env`,
  dataDir: "/var/lib/just-dashboard",
  backupDir: "/var/backups/just-dashboard",
  container: "just-dashboard-uninstall",
  actor: "operator",
  startedAt: earlier,
  updatedAt: now,
}

export const usageBody = '{"version":"0.8.2","usedToday":true,"usedThisWeek":true}'
export const usagePing = {
  enabled: true,
  choice: "undecided",
  siteUrl: "https://just-dashboard.com",
  nextBody: usageBody,
}

function withoutHistory(report: unknown) {
  const status = { ...(report as Record<string, unknown>) }
  delete status.history
  return status
}

export async function mockDashboard(page: Page, report: unknown = update) {
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    if (path === "/auth/session") return json(route, user)
    // The page asks for the report without the changelog and reads that once from a route of
    // its own. As on the server, a request that does not say so gets the whole of it.
    if (path === "/dashboard/update") {
      const asked = url.searchParams.get("history") === "false"
      return json(route, asked ? withoutHistory(report) : report)
    }
    if (path === "/dashboard/update/history") {
      return json(route, { history: (report as { history?: unknown[] }).history ?? [] })
    }
    if (path === "/dashboard/config") return json(route, config)
    if (path === "/dashboard/uninstall") return json(route, { supported: true })
    if (path === "/dashboard/uninstall/plan") return json(route, uninstallPlan)
    if (path === "/dashboard/usage-ping") return json(route, usagePing)
    if (path === "/dashboard/config/log") {
      return route.fulfill({ status: 200, contentType: "text/plain", body: wholeLog })
    }
    return json(route, [])
  })
}
