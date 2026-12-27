import { currentDashboard } from "./current-dashboard"
import type { Page, Route } from "@playwright/test"
import { showcaseFleet } from "./deploy-fixture"

/**
 * A self-hosting server's volumes, as /docker/volumes draws them: a shop
 * stack's database, cache and uploads (the uploads shared by two containers,
 * one of them read-only), a monitoring stack, standalone services, a workflow
 * engine whose container is stopped, a Nextcloud stack taken down with its
 * data left behind, an anonymous volume a removed container left, an empty
 * one nobody filled, and a plugin volume Docker cannot measure. Five of them
 * are covered by a backup job, one of those by a paused one.
 */

export const volumesAt = Date.now()
const ago = (hours: number) => new Date(volumesAt - hours * 3600_000).toISOString()
const KB = 1024
const MB = 1024 * KB
const GB = 1024 * MB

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
    lastLoginAt: ago(1),
    createdAt: ago(900),
  },
}

type State = "running" | "exited" | "restarting" | "paused"

function container(id: string, name: string, image: string, state: State, composeStack?: string) {
  return {
    id: id.repeat(16).slice(0, 16),
    names: [`/${name}`],
    name,
    image,
    imageId: `sha256:${id.repeat(64).slice(0, 64)}`,
    command: "",
    state,
    status: state === "running" ? "Up 3 days" : "Exited (0) 2 days ago",
    createdAt: ago(24 * 9),
    startedAt: ago(72),
    uptimeSeconds: state === "running" ? 72 * 3600 : 0,
    ports: [],
    labels: composeStack ? { "com.docker.compose.project": composeStack } : {},
    networks: ["bridge"],
    exposure: [],
    hasHealthcheck: false,
    inspected: state === "running",
    composeStack,
  }
}

export const CONTAINERS = [
  container("1", "shop-web-1", "ghcr.io/acme/shop:2.4.1", "running", "shop"),
  container("2", "shop-worker-1", "ghcr.io/acme/shop:2.4.1", "running", "shop"),
  container("3", "shop-db-1", "postgres:16", "running", "shop"),
  container("4", "shop-cache-1", "redis:7.2-alpine", "running", "shop"),
  container("5", "monitoring-prometheus-1", "prom/prometheus:v2.54.1", "running", "monitoring"),
  container("6", "monitoring-grafana-1", "grafana/grafana:11.2.0", "running", "monitoring"),
  container("7", "minio", "minio/minio:latest", "running"),
  container("8", "vaultwarden", "vaultwarden/server:1.32.0", "running"),
  container("9", "n8n", "n8nio/n8n:1.64.3", "exited"),
  container("a", "uptime-kuma", "louislam/uptime-kuma:1", "running"),
  container("b", "jellyfin", "jellyfin/jellyfin:10.9.11", "running"),
]

const byName = new Map(CONTAINERS.map((c) => [c.name, c]))

function mount(name: string, destination: string, readOnly = false) {
  const c = byName.get(name)!
  return {
    id: c.id,
    name: c.name,
    state: c.state,
    destination,
    readOnly,
    stack: c.composeStack,
  }
}

const compose = (project: string, volume: string) => ({
  "com.docker.compose.project": project,
  "com.docker.compose.volume": volume,
  "com.docker.compose.version": "2.29.7",
})

function volume(
  name: string,
  options: {
    size: number
    /** Docker's count of what references it; -1 when it has not measured it. */
    refCount?: number
    created: number
    labels?: Record<string, string>
    driver?: string
    /** Driver options, which only the inspect route returns; the list carries their kind. */
    options?: Record<string, string>
    mountType?: string
    usedBy?: ReturnType<typeof mount>[]
  },
) {
  const usedBy = options.usedBy ?? []
  const driver = options.driver ?? "local"
  const mountpoint = `/var/lib/docker/volumes/${name}/_data`
  const opts = options.options ?? {}
  // Where its files always are, as the inspect route says: a plain local
  // volume's mountpoint, a bind volume's folder, none for a share or a plugin.
  const dataPath =
    driver !== "local"
      ? undefined
      : !opts.type && !opts.device
        ? mountpoint
        : options.mountType === "bind" && opts.device?.startsWith("/")
          ? opts.device
          : undefined
  // Where its files are kept when no folder here holds them, as the server
  // reads it (`dockerx.VolumeFolder`): a share, memory, another mount, another
  // driver's.
  const elsewhere =
    dataPath || (driver === "local" && !opts.type && !opts.device)
      ? undefined
      : driver !== "local"
        ? "driver"
        : opts.type === "tmpfs"
          ? "memory"
          : ["nfs", "nfs4", "cifs", "smb3"].includes(opts.type ?? "")
            ? "share"
            : "mount"
  return {
    name,
    driver,
    mountpoint,
    // A few hours past the day, as a real creation time is.
    createdAt: ago(options.created + 3.4),
    scope: "local",
    labels: options.labels ?? {},
    size: options.size,
    refCount: options.refCount ?? usedBy.length,
    inUse: usedBy.length > 0,
    usedBy,
    mountType: options.mountType,
    options: options.options,
    dataPath,
    elsewhere,
  }
}

/** One more volume, and a container's mount of it, for a test that needs a kind the list has none of. */
export const volumeLike = volume
export const mountLike = mount

const ANONYMOUS = "3f9ad2c81e7b4f60a5d29c3e8b7f1a04d6e2c95b8a7f3d1e0c4b6a92f8e5d7c1"

export const VOLUMES = [
  volume("minio-data", {
    size: 14.2 * GB,
    created: 24 * 210,
    usedBy: [mount("minio", "/data")],
  }),
  volume("shop_uploads", {
    size: 6.1 * GB,
    created: 24 * 96,
    labels: compose("shop", "uploads"),
    usedBy: [mount("shop-web-1", "/app/uploads"), mount("shop-worker-1", "/app/uploads", true)],
  }),
  volume("monitoring_prometheus", {
    size: 3.8 * GB,
    created: 24 * 120,
    labels: compose("monitoring", "prometheus"),
    usedBy: [mount("monitoring-prometheus-1", "/prometheus")],
  }),
  volume("shop_pgdata", {
    size: 2.4 * GB,
    created: 24 * 96,
    labels: compose("shop", "pgdata"),
    usedBy: [mount("shop-db-1", "/var/lib/postgresql/data")],
  }),
  volume("nextcloud_db", {
    size: 1.9 * GB,
    refCount: 0,
    created: 24 * 340,
    labels: compose("nextcloud", "db"),
  }),
  volume("jellyfin-config", {
    size: 1.3 * GB,
    created: 24 * 160,
    usedBy: [mount("jellyfin", "/config")],
  }),
  volume("nextcloud_html", {
    size: 840 * MB,
    refCount: 0,
    created: 24 * 340,
    labels: compose("nextcloud", "html"),
  }),
  volume("n8n_data", {
    size: 412 * MB,
    created: 24 * 58,
    usedBy: [mount("n8n", "/home/node/.n8n")],
  }),
  volume(ANONYMOUS, {
    size: 210 * MB,
    refCount: 0,
    created: 24 * 31,
    labels: { "com.docker.volume.anonymous": "" },
  }),
  volume("monitoring_grafana", {
    size: 126 * MB,
    created: 24 * 120,
    labels: compose("monitoring", "grafana"),
    usedBy: [mount("monitoring-grafana-1", "/var/lib/grafana")],
  }),
  volume("uptime-kuma", {
    size: 95 * MB,
    created: 24 * 75,
    usedBy: [mount("uptime-kuma", "/app/data")],
  }),
  volume("shop_redis", {
    size: 48 * MB,
    created: 24 * 96,
    labels: compose("shop", "redis"),
    usedBy: [mount("shop-cache-1", "/data")],
  }),
  volume("vaultwarden-data", {
    size: 38 * MB,
    created: 24 * 400,
    usedBy: [mount("vaultwarden", "/data")],
  }),
  volume("scratch", { size: 0, refCount: 0, created: 30 }),
  volume("nas-backups", {
    size: 0,
    refCount: -1,
    created: 24 * 44,
    mountType: "cifs",
    options: {
      type: "cifs",
      device: "//nas.lan/backups",
      o: "addr=10.0.0.5,username=backup,password=hunter2,vers=3.0",
    },
  }),
  volume("jellyfin-media", {
    size: -1,
    refCount: -1,
    created: 24 * 160,
    driver: "rclone",
    usedBy: [mount("jellyfin", "/media", true)],
  }),
]

/**
 * Volumes only the Configuration view's tests add (`mockVolumes({ volumes })`),
 * so the Volumes table's counts stay those of `VOLUMES`: an NFS share Jellyfin
 * reads, and a volume made outside compose that the shop stack's file declares
 * `external` and its worker mounts.
 */
export const CONFIG_VOLUMES = [
  volume("media-nfs", {
    size: -1,
    refCount: -1,
    created: 24 * 60,
    mountType: "nfs",
    options: { type: "nfs", o: "addr=192.0.2.10,rw,nfsvers=4", device: ":/exports/media" },
    usedBy: [mount("jellyfin", "/srv/media", true)],
  }),
  volume("shared-backups", {
    size: 3.3 * GB,
    created: 24 * 200,
    labels: { "com.example.team": "ops" },
    usedBy: [mount("shop-worker-1", "/backups")],
  }),
]

/** The compose files `GET /docker/stacks/{name}/config` answers with. */
export const COMPOSE_FILES: Record<string, string> = {
  shop: `name: shop
services:
  web:
    image: ghcr.io/acme/shop:2.4.1
    volumes:
      - uploads:/app/uploads
  worker:
    image: ghcr.io/acme/shop:2.4.1
    volumes:
      - uploads:/app/uploads:ro
      - backups:/backups
  db:
    image: postgres:16
    volumes:
      - pgdata:/var/lib/postgresql/data
  cache:
    image: redis:7.2-alpine
    volumes:
      - redis:/data

volumes:
  pgdata:
  uploads:
    labels:
      com.example.webhook.token: s3cret-hook
  redis:
  backups:
    external: true
    name: shared-backups
`,
}

/**
 * What the server sends below system.admin: each credential in a driver
 * option or a label withheld, as `dockerx.MaskLabels` withholds it.
 */
function withheld<T extends { options?: Record<string, string>; labels: Record<string, string> }>(
  v: T,
): T {
  const hide = (value: string) =>
    value.replace(/(password|pass|secret|credentials|token)=[^,]*/gi, "$1=••• hidden")
  const map = (m: Record<string, string> | undefined) =>
    m &&
    Object.fromEntries(
      Object.entries(m).map(([k, value]) => [
        k,
        /pass|secret|token|credential/i.test(k) ? "••• hidden" : hide(value),
      ]),
    )
  return { ...v, options: map(v.options), labels: map(v.labels)! }
}

/** The Engine's `docker volume inspect` document for one of these volumes. */
function inspectOf(v: (typeof VOLUMES)[number]) {
  return {
    CreatedAt: v.createdAt,
    Driver: v.driver,
    Labels: Object.keys(v.labels).length > 0 ? v.labels : null,
    Mountpoint: v.mountpoint,
    Name: v.name,
    Options: v.options ?? null,
    Scope: v.scope,
  }
}

/**
 * A deployment's database, under its compose project `jd-e111`, which the
 * fleet names shop-stack, and what a deployment taken down left: `jd-e110`,
 * the fleet's status-page. Added by `deployment: true`.
 */
export const DEPLOYMENT_CONTAINER = {
  ...container("c", "jd-e111-db-1", "postgres:16-alpine", "running", "jd-e111"),
  labels: {
    "com.docker.compose.project": "jd-e111",
    "io.just-dashboard.managed": "true",
    "io.just-dashboard.environment-id": "111",
    "io.just-dashboard.release-number": "12",
  },
}

export const DEPLOYMENT_VOLUMES = [
  volume("jd-e111_pgdata", {
    size: 3.1 * GB,
    created: 24 * 20,
    labels: compose("jd-e111", "pgdata"),
    usedBy: [
      {
        id: DEPLOYMENT_CONTAINER.id,
        name: DEPLOYMENT_CONTAINER.name,
        state: DEPLOYMENT_CONTAINER.state,
        destination: "/var/lib/postgresql/data",
        readOnly: false,
        stack: "jd-e111",
      },
    ],
  }),
  volume("jd-e110_uploads", {
    size: 640 * MB,
    refCount: 0,
    created: 24 * 40,
    labels: compose("jd-e110", "uploads"),
  }),
]

/**
 * The dashboard run as a compose project of another name (`panel`), whose
 * backend says it is the dashboard by its role label: only the containers'
 * socket says that, so before its first frame the volume reads as the
 * project's own. Added by `dashboard: true`.
 */
export const DASHBOARD_CONTAINER = {
  ...container("d", "panel-backend-1", "ghcr.io/acme/panel:1.0.0", "running", "panel"),
  labels: {
    "com.docker.compose.project": "panel",
    "com.docker.compose.service": "backend",
    "io.just-dashboard.role": "dashboard",
  },
}

export const DASHBOARD_VOLUME = volume("panel_data", {
  size: 52 * MB,
  created: 24 * 30,
  labels: compose("panel", "data"),
  usedBy: [
    {
      id: DASHBOARD_CONTAINER.id,
      name: DASHBOARD_CONTAINER.name,
      state: DASHBOARD_CONTAINER.state,
      destination: "/var/lib/just-dashboard",
      readOnly: false,
      stack: "panel",
    },
  ],
})

export const STACKS = [
  { name: "shop", deployed: true, running: 4, total: 4, state: "running" },
  { name: "monitoring", deployed: true, running: 2, total: 2, state: "running" },
  { name: "nextcloud", deployed: false, running: 0, total: 2, state: "not-deployed" },
].map((s) => ({
  ...s,
  workingDir: `/opt/stacks/${s.name}`,
  configFiles: [`/opt/stacks/${s.name}/compose.yaml`],
  services: [],
  managed: true,
  declared: [],
  containers: s.running,
  orphans: [],
  summary: s.deployed ? `Running · ${s.running}/${s.total} services` : "Not deployed",
}))

function covered(
  name: string,
  job: { id: number; name: string; enabled?: boolean },
  lastBackupHours?: number,
) {
  return {
    kind: "volume",
    id: name,
    name,
    paths: [`/var/lib/docker/volumes/${name}/_data`],
    suggest: { name: `Volume ${name}`, sources: [`/var/lib/docker/volumes/${name}/_data`] },
    coveredBy: [
      {
        jobId: job.id,
        jobName: job.name,
        enabled: job.enabled ?? true,
        state: job.enabled === false ? "paused" : "backed_up",
        lastBackupAt: lastBackupHours === undefined ? undefined : ago(lastBackupHours),
      },
    ],
    protected: job.enabled ?? true,
    lastBackupAt: lastBackupHours === undefined ? undefined : ago(lastBackupHours),
  }
}

function uncovered(name: string, folder = `/var/lib/docker/volumes/${name}/_data`) {
  return {
    kind: "volume",
    id: name,
    name,
    paths: [folder],
    suggest: { name: `Volume ${name}`, sources: [folder] },
    coveredBy: [],
    protected: false,
  }
}

/**
 * A volume as the coverage report lists it: from the folder its files are in
 * at every moment, or, with none here, where they are kept and no job (as
 * `volumeBackupResource` does).
 */
export function coverageOf(v: ReturnType<typeof volume>) {
  if (v.elsewhere)
    return {
      kind: "volume",
      id: v.name,
      name: v.name,
      detail: v.usedBy.length ? `Mounted by ${v.usedBy.map((u) => u.name).join(", ")}` : undefined,
      suggest: { name: v.name, sources: null },
      coveredBy: [],
      protected: false,
      elsewhere: v.elsewhere,
    }
  return COVERED.get(v.name) ?? uncovered(v.name, v.dataPath)
}

const SHOP = { id: 3, name: "Shop data" }
const COVERED = new Map([
  ["shop_pgdata", covered("shop_pgdata", SHOP, 3.2)],
  ["shop_uploads", covered("shop_uploads", SHOP, 3.2)],
  ["vaultwarden-data", covered("vaultwarden-data", { id: 4, name: "Passwords" }, 0.8)],
  ["monitoring_grafana", covered("monitoring_grafana", { id: 5, name: "Dashboards" }, 26)],
  ["minio-data", covered("minio-data", { id: 6, name: "Object storage", enabled: false }, 24 * 9)],
])

/** The coverage with the jobs that take only a volume's mountpoint named on it (`emptyBy`). */
function withEmptyBy(report: typeof BACKUP_RESOURCES, emptyBy?: Record<string, string[]>) {
  if (!emptyBy) return report
  return {
    ...report,
    resources: report.resources.map((resource) =>
      emptyBy[resource.id]
        ? {
            ...resource,
            emptyBy: emptyBy[resource.id].map((jobName, i) => ({
              jobId: 90 + i,
              jobName,
              enabled: true,
            })),
          }
        : resource,
    ),
  }
}

export const BACKUP_RESOURCES = {
  resources: VOLUMES.map(coverageOf),
  unavailable: {},
}

function entry(root: string, name: string, isDir: boolean, size = 0) {
  return {
    name,
    path: `${root}/${name}`,
    size,
    mode: isDir ? "drwxr-xr-x" : "-rw-r--r--",
    modeOctal: isDir ? "0755" : "0644",
    isDir,
    isSymlink: false,
    modified: ago(2),
    owner: "999",
    group: "999",
    uid: 999,
    gid: 999,
  }
}

function listing(path: string) {
  const root = path.replace(/\/$/, "")
  return {
    path: root,
    parent: root.replace(/\/[^/]+$/, ""),
    entries: root.endsWith("shop_pgdata/_data")
      ? [
          entry(root, "base", true),
          entry(root, "global", true),
          entry(root, "pg_wal", true),
          entry(root, "PG_VERSION", false, 3),
          entry(root, "postgresql.conf", false, 29 * KB),
          entry(root, "pg_hba.conf", false, 5 * KB),
        ]
      : [entry(root, "data", true), entry(root, "config.json", false, 2 * KB)],
    roots: ["/"],
  }
}

/**
 * What `/files/usage` walks under a volume's directory: its bytes and files,
 * and the largest entries at its top. A volume nothing has written to is
 * empty, as `scratch` is.
 */
function usage(path: string, volumes: typeof VOLUMES) {
  const root = path.replace(/\/$/, "")
  const size = Math.max(volumes.find((v) => v.mountpoint === root)?.size ?? 0, 0)
  const largest = root.endsWith("shop_pgdata/_data")
    ? [
        { name: "base", bytes: 1.9 * GB, isDir: true },
        { name: "pg_wal", bytes: 480 * MB, isDir: true },
        { name: "global", bytes: 18 * MB, isDir: true },
        { name: "postgresql.conf", bytes: 29 * KB, isDir: false },
      ]
    : root.endsWith("scratch/_data")
      ? []
      : [
          { name: "data", bytes: Math.max(size - 2 * KB, 0), isDir: true },
          { name: "config.json", bytes: 2 * KB, isDir: false },
        ]
  const bytes = largest.reduce((sum, e) => sum + e.bytes, 0)
  return {
    path: root,
    bytes,
    files: largest.length === 0 ? 0 : 3412,
    dirs: largest.filter((e) => e.isDir).length,
    truncated: false,
    elapsedMs: 40,
    largest: largest.map((e) => ({ ...e, path: `${root}/${e.name}` })),
  }
}

export type VolumeMocks = {
  /** Every mutation the page sent, as `METHOD path?query`. */
  calls: string[]
  /** Sends a containers frame down the socket, as the daemon does on a state change. */
  frame: (containers: typeof CONTAINERS) => void
  /** While set, a socket that opens is sent nothing until `frame` is called. */
  holdFrames: boolean
  /** The containers the socket's first frame carries. */
  containers: typeof CONTAINERS
}

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
}

export async function mockVolumes(
  page: Page,
  options: {
    volumes?: typeof VOLUMES
    capabilities?: string[]
    /** Leave the backup coverage unanswered, as it is for a reader the route refuses. */
    noBackups?: boolean
    /** Volumes the daemon refuses to delete, as it does one a container has mounted since. */
    refuse?: string[]
    /** What the daemon's prune reports instead of what this fixture would delete. */
    pruned?: string[]
    /** A deployment's volume and a downed deployment's, and the fleet that names them. */
    deployment?: boolean
    /** The dashboard's own volume, under a compose project not called just-dashboard. */
    dashboard?: boolean
    /**
     * Jobs, by volume, that take only its mountpoint (made by Back up… before
     * it read a bind volume's folder), as the coverage names them.
     */
    emptyBy?: Record<string, string[]>
  } = {},
): Promise<VolumeMocks> {
  const sockets: { send: (message: string) => void }[] = []
  let volumes = [
    ...(options.volumes ?? VOLUMES),
    ...(options.deployment ? DEPLOYMENT_VOLUMES : []),
    ...(options.dashboard ? [DASHBOARD_VOLUME] : []),
  ]
  const containers = [
    ...CONTAINERS,
    ...(options.deployment ? [DEPLOYMENT_CONTAINER] : []),
    ...(options.dashboard ? [DASHBOARD_CONTAINER] : []),
  ]
  const mocks: VolumeMocks = {
    calls: [],
    frame: (sent) => {
      for (const ws of sockets) ws.send(JSON.stringify({ type: "containers", data: sent }))
    },
    holdFrames: false,
    containers,
  }
  const session = options.capabilities ? { ...user, capabilities: options.capabilities } : user
  const admin = session.capabilities.includes("system.admin")
  const served = <T extends (typeof VOLUMES)[number]>(v: T): T => (admin ? v : withheld(v))

  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    sockets.push(ws)
    if (!mocks.holdFrames) ws.send(JSON.stringify({ type: "containers", data: containers }))
  })

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const method = request.method()
    if (method !== "GET") mocks.calls.push(`${method} ${path}${url.search}`)
    switch (path) {
      case "/auth/session":
        return json(route, session)
      case "/dashboard/update":
        return json(route, currentDashboard("0.7.1"))
      case "/docker/ping":
        return json(route, { available: true, serverVersion: "29.8.0" })
      case "/docker/containers/":
        return json(route, containers)
      case "/deploy/":
        if (!options.deployment) break
        return json(route, {
          deployments: showcaseFleet,
          activeWork: [],
          slots: { heavyUsed: 0, heavyCapacity: 1, lightUsed: 0, lightCapacity: 4 },
        })
      case "/docker/stacks/":
        return json(route, STACKS)
      case "/docker/volumes/":
        if (method === "POST") {
          const body = JSON.parse(request.postData() ?? "{}") as { name: string }
          const made = volume(body.name, { size: 0, refCount: 0, created: 0 })
          volumes = [...volumes, made]
          return json(route, made)
        }
        // The list route carries what options mount, never the options, and
        // where the files are as the inspect does (`dataPath`, `elsewhere`).
        return json(
          route,
          volumes.map((v) => ({ ...v, options: undefined })),
        )
      case "/docker/volumes/prune": {
        // The daemon's own filter: local, no driver options, nothing mounting it.
        const gone = options.pruned
          ? volumes.filter((v) => options.pruned!.includes(v.name))
          : volumes.filter((v) => v.usedBy.length === 0 && v.driver === "local" && !v.mountType)
        volumes = volumes.filter((v) => !gone.includes(v))
        return json(route, {
          kind: "volumes",
          spaceReclaimed: gone.reduce((sum, v) => sum + Math.max(v.size, 0), 0),
          items: gone.map((v) => v.name),
        })
      }
      case "/backups/resources":
        if (options.noBackups) {
          return json(route, { error: { code: "forbidden", message: "Not allowed" } }, 403)
        }
        return json(
          route,
          withEmptyBy(
            options.deployment
              ? {
                  ...BACKUP_RESOURCES,
                  resources: [
                    ...BACKUP_RESOURCES.resources,
                    ...DEPLOYMENT_VOLUMES.map((v) => uncovered(v.name)),
                  ],
                }
              : options.volumes
                ? { ...BACKUP_RESOURCES, resources: volumes.map(coverageOf) }
                : BACKUP_RESOURCES,
            options.emptyBy,
          ),
        )
      case "/files/list":
        return json(route, listing(url.searchParams.get("path") ?? "/"))
      case "/files/usage":
        return json(route, usage(url.searchParams.get("path") ?? "/", volumes))
    }
    const config = /^\/docker\/stacks\/([^/]+)\/config$/.exec(path)
    if (config) {
      const name = decodeURIComponent(config[1])
      const content = COMPOSE_FILES[name]
      if (!content) return json(route, { error: { code: "not_found", message: "Not found" } }, 404)
      return json(route, { path: `/opt/stacks/${name}/compose.yaml`, content, revision: "r1" })
    }
    const raw = /^\/docker\/volumes\/([^/]+)\/raw$/.exec(path)
    if (raw) {
      const found = volumes.find((v) => v.name === decodeURIComponent(raw[1]))
      if (!found)
        return json(route, { error: { code: "not_found", message: "No such volume" } }, 404)
      return json(route, inspectOf(served(found)))
    }
    const one = /^\/docker\/volumes\/([^/]+)$/.exec(path)
    if (one) {
      const name = decodeURIComponent(one[1])
      const found = volumes.find((v) => v.name === name)
      if (method === "DELETE") {
        if (options.refuse?.includes(name)) {
          return json(
            route,
            { error: { code: "conflict", message: `remove ${name}: volume is in use` } },
            409,
          )
        }
        volumes = volumes.filter((v) => v.name !== name)
        return route.fulfill({ status: 204 })
      }
      if (!found)
        return json(route, { error: { code: "not_found", message: "No such volume" } }, 404)
      return json(route, served(found))
    }
    return json(route, { error: { code: "not_available", message: "Not mocked" } }, 503)
  })
  return mocks
}
