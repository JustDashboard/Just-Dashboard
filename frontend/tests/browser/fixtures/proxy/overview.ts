import { inThirtyDays, json, now, yesterday, type ProxyRoutes } from "./shared"

/**
 * A host as the overview is opened on in practice: mostly routes the
 * dashboard wrote for deployments, each with its own access and error log,
 * beside a hand-written site or two. One upstream has stopped answering, one
 * route was left by a deleted deployment, one site is plain HTTP and one is
 * switched off, so the cards have every state to say and an order to keep.
 */

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()

type Owner = { projectId: number; environmentId: number; project: string; environment: string }

function deployment(env: number, domain: string, port: number, owner?: Owner) {
  const name = `just-dashboard-env-${env}.conf`
  return {
    name,
    kind: "nginx",
    path: `/etc/nginx/sites-available/${name}`,
    enabledPath: `/etc/nginx/sites-enabled/${name}`,
    enabled: true,
    layout: "sites-available",
    formEditable: false,
    serverNames: [domain],
    listen: ["80", "443 ssl"],
    upstreams: [`http://127.0.0.1:${port}`],
    tls: true,
    certPath: `/etc/letsencrypt/live/${domain}/fullchain.pem`,
    owner,
    modified: now,
    size: 2100,
  }
}

const owner = (projectId: number, project: string, environment = "production"): Owner => ({
  projectId,
  environmentId: projectId * 10,
  project,
  environment,
})

export const overviewSites = [
  deployment(1, "shop.example.com", 3101, owner(1, "shop")),
  deployment(2, "api.example.com", 3102, owner(2, "api")),
  deployment(3, "docs.example.com", 3103, owner(3, "docs")),
  deployment(4, "staging.example.com", 3104, owner(4, "shop", "staging")),
  deployment(5, "status.example.com", 3105, owner(5, "status")),
  // Its deployment was deleted and the route stayed.
  deployment(6, "old-campaign.example.com", 3106),
  {
    name: "legacy.example.com",
    kind: "nginx",
    path: "/etc/nginx/sites-available/legacy.example.com",
    enabledPath: "/etc/nginx/sites-enabled/legacy.example.com",
    enabled: true,
    layout: "sites-available",
    formEditable: true,
    serverNames: ["legacy.example.com"],
    listen: ["80"],
    upstreams: ["http://127.0.0.1:8080"],
    tls: false,
    modified: now,
    size: 400,
  },
  {
    name: "downloads.example.com",
    kind: "nginx",
    path: "/etc/nginx/sites-available/downloads.example.com",
    enabledPath: "/etc/nginx/sites-enabled/downloads.example.com",
    enabled: true,
    layout: "sites-available",
    formEditable: true,
    serverNames: ["downloads.example.com"],
    listen: ["443 ssl"],
    upstreams: [],
    roots: ["/var/www/downloads"],
    tls: true,
    certPath: "/etc/letsencrypt/live/downloads.example.com/fullchain.pem",
    modified: now,
    size: 700,
  },
  {
    name: "parked.example.com",
    kind: "nginx",
    path: "/etc/nginx/sites-available/parked.example.com",
    enabledPath: "/etc/nginx/sites-enabled/parked.example.com",
    enabled: false,
    layout: "sites-available",
    formEditable: true,
    serverNames: ["parked.example.com"],
    listen: ["80"],
    upstreams: ["http://127.0.0.1:9000"],
    tls: false,
    modified: now,
    size: 300,
  },
]

function certificate(domain: string, daysLeft: number, usedBy: string) {
  return {
    name: domain,
    path: `/etc/letsencrypt/live/${domain}/fullchain.pem`,
    domains: [domain],
    issuer: "E7",
    notBefore: yesterday,
    notAfter: daysLeft === 30 ? inThirtyDays : inDays(daysLeft),
    daysLeft,
    expired: daysLeft < 0,
    expiring: daysLeft >= 0 && daysLeft < 30,
    selfSigned: false,
    source: "certbot",
    usedBy: [usedBy],
  }
}

export const overviewCertificates = [
  certificate("shop.example.com", 71, "just-dashboard-env-1.conf"),
  certificate("api.example.com", 12, "just-dashboard-env-2.conf"),
  certificate("docs.example.com", 64, "just-dashboard-env-3.conf"),
  certificate("staging.example.com", 83, "just-dashboard-env-4.conf"),
  certificate("status.example.com", 58, "just-dashboard-env-5.conf"),
  certificate("old-campaign.example.com", 40, "just-dashboard-env-6.conf"),
  certificate("downloads.example.com", 77, "downloads.example.com"),
]

function target(site: (typeof overviewSites)[number], state: string, ms?: number) {
  return {
    site: site.serverNames[0],
    kind: "http",
    directive: "proxy_pass",
    address: site.upstreams[0].replace("http://", ""),
    file: site.path,
    line: 12,
    state,
    ms,
    owner: state === "up" ? "docker-proxy" : undefined,
  }
}

export const overviewUpstreams = {
  checkedAt: now,
  targets: [
    target(overviewSites[0], "up", 4),
    // The application behind the API stopped: every request is a 502.
    target(overviewSites[1], "refused"),
    target(overviewSites[2], "up", 2),
    target(overviewSites[3], "up", 9),
    target(overviewSites[4], "up", 3),
    target(overviewSites[5], "refused"),
    target(overviewSites[6], "up", 6),
  ],
}

function hour(site: string, requests: number, failed = 0) {
  const points = Array.from({ length: 60 }, (_, index) => {
    const start = new Date(Date.now() - (59 - index) * 60_000)
    start.setUTCSeconds(0, 0)
    const total = Math.round((requests / 60) * (0.7 + ((index * 7) % 10) / 16))
    return {
      start: start.toISOString(),
      total,
      refused: Math.round(total * 0.04),
      failed: Math.round((failed / 60) * (index > 40 ? 2 : 0.5)),
      bytes: total * 14_000,
    }
  })
  return {
    site,
    file: `/etc/nginx/sites-available/${site}`,
    engine: "nginx",
    status: "available",
    requests,
    errorRate: requests ? failed / requests : 0,
    bytes: requests * 14_000,
    complete: true,
    points,
  }
}

export const overviewTraffic = {
  observedAt: now,
  sites: [
    hour("just-dashboard-env-1.conf", 4820, 6),
    hour("just-dashboard-env-2.conf", 1310, 212),
    hour("just-dashboard-env-3.conf", 640),
    hour("just-dashboard-env-4.conf", 96),
    hour("just-dashboard-env-5.conf", 1440),
    hour("just-dashboard-env-6.conf", 3, 3),
    hour("downloads.example.com", 212),
    {
      site: "legacy.example.com",
      file: "/etc/nginx/sites-available/legacy.example.com",
      engine: "nginx",
      status: "unavailable",
      reason:
        "This site keeps no access log of its own: its requests go to nginx's shared log, which the dashboard does not split by site.",
      requests: 0,
      errorRate: 0,
      bytes: 0,
      complete: true,
      points: [],
    },
  ],
}

const REFUSED = "connect() failed (N: Connection refused) while connecting to upstream"

export const overviewErrors = {
  scope: "all",
  path: "/var/log/nginx/error.log",
  exists: true,
  since: ago(24 * 60),
  complete: true,
  lines: 236,
  groups: [
    {
      pattern: REFUSED,
      level: "error",
      count: 212,
      first: ago(47),
      last: ago(1),
      sample:
        '2026/12/11 13:07:35 [error] 1234#1234: *7 connect() failed (111: Connection refused) while connecting to upstream, client: 203.0.113.9, server: api.example.com, request: "GET /v1/orders HTTP/1.1", upstream: "http://127.0.0.1:3102/v1/orders", host: "api.example.com"',
      upstream: "127.0.0.1:3102",
      server: "api.example.com",
      site: "just-dashboard-env-2.conf",
      title: "Your app is not running on 127.0.0.1:3102",
      advice:
        "Nothing accepted the connection there. Start the app, or point the site at the port it really listens on.",
    },
    {
      pattern: "client intended to send too large body: N bytes",
      level: "error",
      count: 18,
      first: ago(600),
      last: ago(95),
      sample:
        '2026/12/11 11:32:10 [error] 1234#1234: *9 client intended to send too large body: 28412011 bytes, client: 198.51.100.23, server: shop.example.com, request: "POST /upload HTTP/1.1", host: "shop.example.com"',
      server: "shop.example.com",
      site: "just-dashboard-env-1.conf",
      title: "An upload was larger than the site allows",
      advice: "Raise the site's upload limit in its form if uploads this large are expected.",
    },
    {
      pattern: REFUSED,
      level: "error",
      count: 3,
      first: ago(1300),
      last: ago(410),
      sample:
        '2026/12/10 16:12:01 [error] 1234#1234: *3 connect() failed (111: Connection refused) while connecting to upstream, client: 203.0.113.80, server: old-campaign.example.com, request: "GET / HTTP/1.1", upstream: "http://127.0.0.1:3106/", host: "old-campaign.example.com"',
      upstream: "127.0.0.1:3106",
      server: "old-campaign.example.com",
      site: "just-dashboard-env-6.conf",
      title: "Your app is not running on 127.0.0.1:3106",
      advice:
        "Nothing accepted the connection there. Start the app, or point the site at the port it really listens on.",
    },
    {
      pattern:
        "SSL_do_handshake() failed (SSL: error:N:SSL routines::unexpected eof while reading)",
      level: "info",
      count: 3,
      first: ago(900),
      last: ago(300),
      sample:
        "2026/12/11 08:02:44 [info] 1234#1234: *5 SSL_do_handshake() failed (SSL: error:0A000126:SSL routines::unexpected eof while reading) while SSL handshaking, client: 203.0.113.55, server: 0.0.0.0:443",
    },
  ],
  sources: [
    { path: "/var/log/nginx/error.log", exists: true, lines: 3, complete: true },
    ...overviewSites
      .filter((site) => site.name.startsWith("just-dashboard-env-"))
      .map((site, index) => ({
        site: site.name,
        path: `/var/log/nginx/${site.name}.error.log`,
        exists: index !== 3,
        lines: index === 1 ? 212 : index === 0 ? 18 : index === 5 ? 3 : 0,
        complete: true,
      })),
  ],
}

const AGENTS = ["Mozilla/5.0 Chrome/140.0", "Mozilla/5.0 Safari/605.1", "curl/8.5.0"]

/** One request as the merged record lists it: stamped with the site that answered. */
function request(index: number) {
  const shapes = [
    { site: 0, method: "GET", path: "/products", status: 200, size: 18_400 },
    { site: 1, method: "GET", path: "/v1/orders", status: 502, size: 166 },
    { site: 0, method: "GET", path: "/cart", status: 200, size: 9_120 },
    { site: 4, method: "GET", path: "/api/status", status: 200, size: 310 },
    { site: 2, method: "GET", path: "/guides/install", status: 200, size: 41_200 },
    { site: 1, method: "POST", path: "/v1/checkout", status: 502, size: 166 },
    { site: 0, method: "POST", path: "/cart/items", status: 201, size: 240 },
    { site: 7, method: "GET", path: "/releases/latest.tar.gz", status: 304, size: 0 },
    { site: 3, method: "GET", path: "/wp-login.php", status: 404, size: 153 },
    { site: 0, method: "GET", path: "/products/4821", status: 200, size: 22_010 },
  ] as const
  const shape = shapes[index % shapes.length]
  const site = overviewSites[shape.site]
  return {
    seq: 5000 - index,
    site: site.name,
    time: new Date(Date.now() - index * 7_000).toISOString(),
    method: shape.method,
    path: shape.path,
    status: shape.status,
    size: shape.size,
    host: site.serverNames[0],
    proto: "HTTP/2.0",
    remoteIp: `198.51.100.${20 + (index % 9)}`,
    userAgent: AGENTS[index % AGENTS.length],
    tls: true,
  }
}

/** GET /proxy/requests: every site's record read as one window. */
export function overviewRequests() {
  const entries = Array.from({ length: 60 }, (_, index) => request(index))
  const total = 8521
  const start = Date.now() - 59 * 60_000
  return {
    status: "available",
    driver: "nginx",
    format: "combined",
    latency: false,
    complete: true,
    observedAt: now,
    entries,
    slowest: [],
    coverage: {
      exists: true,
      from: ago(60 * 24 * 12),
      to: entries[0].time,
      held: 412_880,
      complete: true,
      cursor: 0,
      refreshedAt: now,
    },
    summary: {
      total,
      scanned: total,
      classes: { "2xx": 7902, "3xx": 204, "4xx": 194, "5xx": 221 },
      errorRate: 221 / total,
      clientErrorRate: 194 / total,
      bytes: total * 14_000,
      perMinute: total / 60,
      pages: 3120,
      methods: [
        { value: "GET", count: 7810, errors: 160 },
        { value: "POST", count: 711, errors: 61 },
      ],
      statuses: [
        { value: "200", count: 7780, errors: 0 },
        { value: "502", count: 215, errors: 215 },
        { value: "404", count: 180, errors: 0 },
      ],
      paths: [
        { value: "/products", count: 2210, errors: 0, bytes: 40_664_000 },
        { value: "/v1/orders", count: 890, errors: 160, bytes: 147_740 },
        { value: "/api/status", count: 1440, errors: 0, bytes: 446_400 },
      ],
      hosts: [
        { value: "shop.example.com", count: 4820, errors: 6 },
        { value: "status.example.com", count: 1440, errors: 0 },
        { value: "api.example.com", count: 1310, errors: 212 },
      ],
      clients: [
        { value: "198.51.100.23", count: 912, errors: 12 },
        { value: "198.51.100.7", count: 640, errors: 31 },
      ],
      agents: [
        { value: "Chrome", count: 5120, errors: 140 },
        { value: "Safari", count: 2210, errors: 60 },
      ],
      referers: [{ value: "www.google.com", count: 410, errors: 0 }],
      probes: [{ value: "/wp-login.php", count: 14, errors: 0, refused: 14, probes: 14 }],
      scanners: [],
      buckets: Array.from({ length: 60 }, (_, index) => {
        const all = 110 + ((index * 13) % 70)
        const failed = index > 12 ? 3 + (index % 4) : 0
        const at = new Date(start + index * 60_000)
        at.setUTCSeconds(0, 0)
        return {
          start: at.toISOString(),
          total: all,
          counts: { "2xx": all - failed - 4, "3xx": 2, "4xx": 2, "5xx": failed },
          bytes: all * 14_000,
        }
      }),
      bucketSeconds: 60,
      first: ago(60),
      last: entries[0].time,
      truncated: false,
    },
    sites: [
      ...overviewTraffic.sites.map((reading) => ({
        site: reading.site,
        engine: "nginx",
        status: reading.status,
        reason: "reason" in reading ? reading.reason : undefined,
        requests: reading.requests,
      })),
      {
        site: "parked.example.com",
        engine: "nginx",
        status: "unavailable",
        reason:
          "Nothing has been recorded for this site yet. Its access log is written when the site answers its first request.",
        requests: 0,
      },
    ],
  }
}

function change(id: number, action: string, targetName: string, minutes: number, ok = true) {
  return {
    id,
    ts: ago(minutes),
    userId: 1,
    username: "operator",
    role: "admin",
    ip: "192.0.2.10",
    actor: "operator",
    action,
    target: targetName,
    method: "POST",
    path: "/api/v1/proxy/reload",
    status: ok ? 200 : 409,
    success: ok,
    detail: "",
  }
}

export const overviewChanges = {
  total: 5,
  entries: [
    change(905, "proxy.reload", "nginx", 14),
    change(904, "proxy.site.apply", "just-dashboard-env-2.conf", 15),
    change(903, "certificates.renew", "api.example.com", 190, false),
    change(902, "proxy.site.disable", "parked.example.com", 1500),
    change(901, "certificates.issue", "status.example.com", 2900),
  ],
}

/** The overview's own reads, over the host above. */
export const overview: ProxyRoutes = {
  "/proxy/vhosts": (route) => json(route, overviewSites),
  "/certificates/": (route) => json(route, overviewCertificates),
  "/proxy/upstreams": (route) => json(route, overviewUpstreams),
  "/proxy/traffic": (route) => json(route, overviewTraffic),
  "/proxy/errors": (route) => json(route, overviewErrors),
  "/proxy/requests": (route) => json(route, overviewRequests()),
  "/audit/": (route) => json(route, overviewChanges),
}
