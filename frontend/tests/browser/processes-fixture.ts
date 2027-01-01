import { createHash } from "node:crypto"
import { type Page, type Route } from "@playwright/test"
import { answerLogs, mockLogSockets, type LogMocks } from "./processes-logs-fixture"

/**
 * The processes of a busy server: what runs, what it uses, its units, jobs and logs.
 */

export const now = new Date().toISOString()
export const earlier = new Date(Date.now() - 3 * 3600_000).toISOString()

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

export const process = (over: Record<string, unknown>) => ({
  pid: 100,
  ppid: 1,
  name: "node",
  cmdline: "node /srv/api/server.js",
  username: "deploy",
  status: "sleeping",
  cpuPercent: 12.5,
  memPercent: 4.2,
  rss: 268435456,
  vms: 1073741824,
  threads: 11,
  nice: 0,
  createTime: earlier,
  state: "sleeping",
  manager: "pm2",
  managerName: "api",
  ...over,
})

export const processes = [
  process({ pid: 4021, name: "node", cpuPercent: 42.1 }),
  process({
    pid: 812,
    name: "nginx",
    cmdline: "nginx: master process /usr/sbin/nginx",
    username: "root",
    manager: "systemd",
    managerName: "nginx.service",
    cpuPercent: 1.2,
    rss: 8388608,
  }),
  process({
    pid: 77,
    name: "kworker/0:1",
    cmdline: "",
    username: "root",
    manager: "kernel",
    managerName: "kernel",
    cpuPercent: 0,
    rss: 0,
  }),
  process({
    pid: 5110,
    name: "python3",
    cmdline: "python3 /home/deploy/worker.py",
    manager: "unmanaged",
    managerName: "",
    state: "blocked",
    status: "disk-sleep",
    cpuPercent: 0.5,
  }),
  process({
    pid: 6000,
    name: "defunct",
    cmdline: "",
    manager: "unmanaged",
    managerName: "",
    state: "zombie",
    status: "zombie",
    cpuPercent: 0,
    rss: 0,
  }),
]

export const inventory = {
  processes,
  total: processes.length,
  available: 143,
  truncated: false,
  ratesReady: true,
  users: [
    { value: "root", label: "root", count: 90 },
    { value: "deploy", label: "deploy", count: 53 },
  ],
  states: [
    { value: "sleeping", label: "Sleeping", count: 130 },
    { value: "running", label: "Running", count: 11 },
    { value: "blocked", label: "Blocked", count: 1 },
    { value: "zombie", label: "Zombie", count: 1 },
  ],
  managers: [
    { value: "systemd", label: "systemd", count: 60 },
    { value: "kernel", label: "Kernel", count: 50 },
    { value: "unmanaged", label: "Unmanaged", count: 20 },
    { value: "container", label: "Container", count: 9 },
    { value: "pm2", label: "PM2", count: 4 },
  ],
  groups: [
    {
      key: "pm2:api",
      manager: "pm2",
      name: "api",
      count: 4,
      cpuPercent: 61.3,
      memory: 1073741824,
      ioRate: 1024,
      pid: 4021,
    },
    {
      key: "systemd:nginx.service",
      manager: "systemd",
      name: "nginx.service",
      count: 5,
      cpuPercent: 2.4,
      memory: 46137344,
      ioRate: 0,
      pid: 812,
    },
    {
      key: "container:c13e58c8f7b4",
      manager: "container",
      name: "c13e58c8f7b4",
      label: "postgres",
      count: 18,
      cpuPercent: 9.1,
      memory: 2147483648,
      ioRate: 0,
      pid: 2211,
    },
  ],
  totals: {
    key: "total:",
    manager: "total",
    name: "Every workload",
    count: 143,
    cpuPercent: 80.2,
    memory: 4294967296,
    ioRate: 2048,
  },
}

/**
 * What the recorder kept, per workload and resource: api is the heaviest
 * processor, postgres the heaviest memory and disk, and everything else the
 * rest. Shaped as `GET /system/metrics/workloads` and `/workloads/at` answer.
 */
const RECORDED = [
  {
    key: "pm2:api",
    manager: "pm2",
    name: "api",
    count: 4,
    cpu: 61.3,
    memory: 1073741824,
    disk: 1024,
    network: 0,
  },
  {
    key: "container:c13e58c8f7b4",
    manager: "container",
    name: "c13e58c8f7b4",
    label: "postgres",
    count: 18,
    cpu: 9.1,
    memory: 2147483648,
    disk: 4096,
    network: 2_000_000,
  },
  {
    key: "systemd:nginx.service",
    manager: "systemd",
    name: "nginx.service",
    count: 5,
    cpu: 2.4,
    memory: 46137344,
    disk: 0,
    network: 5_000_000,
  },
  {
    key: "other:",
    manager: "other",
    name: "Everything else",
    other: true,
    count: 116,
    cpu: 7.4,
    memory: 1027604480,
    disk: 512,
    network: 1000,
  },
] as const

const RANGE_SECONDS: Record<string, number> = { "15m": 900, "1h": 3600, "24h": 86400, "7d": 604800 }

export function workloadHistory(url: URL) {
  const by = (url.searchParams.get("by") || "cpu") as "cpu" | "memory" | "disk" | "network"
  const points = Number(url.searchParams.get("points") || 60)
  const to = url.searchParams.get("to") ? Number(url.searchParams.get("to")) * 1000 : Date.now()
  const from = url.searchParams.get("from")
    ? Number(url.searchParams.get("from")) * 1000
    : to - (RANGE_SECONDS[url.searchParams.get("range") ?? "1h"] ?? 3600) * 1000
  const step = Math.max(60_000, Math.round((to - from) / points))
  const buckets = Array.from({ length: Math.floor((to - from) / step) }, (_, i) => from + i * step)
  const ranked = RECORDED.filter((w) => !("other" in w) && w[by] > 0).sort((a, b) => b[by] - a[by])
  const tracks = [...ranked, RECORDED[3]].map((w, n) => {
    const values = buckets.map((_, i) => w[by] * (1 + 0.25 * Math.sin(i / 3 + n)))
    return {
      key: w.key,
      manager: w.manager,
      name: w.name,
      ...("label" in w ? { label: w.label } : {}),
      ...("other" in w ? { other: true } : {}),
      mean: w[by],
      peak: w[by] * 1.25,
      points: buckets.map((ts, i) => ({
        ts: new Date(ts).toISOString(),
        value: values[i],
        peak: values[i] * 1.1,
      })),
    }
  })
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    stepSeconds: step / 1000,
    sampleIntervalSeconds: 60,
    retentionSeconds: 30 * 86400,
    earliest: new Date(to - 30 * 86400_000).toISOString(),
    recording: true,
    by,
    workloads: tracks,
  }
}

function workloadsAt(url: URL) {
  const by = (url.searchParams.get("by") || "cpu") as "cpu" | "memory" | "disk" | "network"
  const instants = url.searchParams.getAll("at").flatMap((a) => a.split(","))
  const ranked = [...RECORDED].sort((a, b) =>
    "other" in a ? 1 : "other" in b ? -1 : b[by] - a[by],
  )
  return {
    recording: true,
    sampleIntervalSeconds: 60,
    by,
    moments: instants.map((at) => ({
      at: new Date(Number(at) * 1000).toISOString(),
      ts: new Date(Number(at) * 1000 - 20_000).toISOString(),
      workloads: ranked.map((w) => ({
        key: w.key,
        manager: w.manager,
        name: w.name,
        ...("label" in w ? { label: w.label } : {}),
        ...("other" in w ? { other: true } : {}),
        count: w.count,
        cpuPercent: w.cpu,
        memory: w.memory,
        diskRate: w.disk,
        // api's network was not measured then: a null, never a zero.
        netRx: w.key === "pm2:api" ? null : w.network * 0.25,
        netTx: w.key === "pm2:api" ? null : w.network * 0.75,
      })),
    })),
  }
}

/** What the detail route adds to a row, per process: where it runs and what it listens on. */
export const DETAIL: Record<number, Record<string, unknown>> = {
  4021: {
    exe: "/usr/bin/node",
    cwd: "/srv/api",
    fileDescriptors: 1020,
    openFilesLimit: 1024,
    listening: [{ proto: "tcp", address: "0.0.0.0", port: 3000 }],
    connections: 7,
    children: 2,
  },
  812: {
    exe: "/usr/sbin/nginx",
    cwd: "/",
    fileDescriptors: 38,
    openFilesLimit: 524288,
    listening: [
      { proto: "tcp", address: "0.0.0.0", port: 80 },
      { proto: "tcp", address: "0.0.0.0", port: 443 },
      { proto: "tcp6", address: "::", port: 443 },
    ],
    connections: 12,
    children: 4,
  },
}

/**
 * The process page's slower read, built from a row: nginx handles the
 * signals a daemon does and runs a library an upgrade replaced; node handles
 * fewer, holds a rotated log open and carries a credential in its
 * environment.
 */
export function inspectFor(row: ReturnType<typeof process>) {
  const nginx = row.name === "nginx"
  return {
    pid: row.pid,
    createTime: row.createTime,
    argv: String(row.cmdline).split(" ").filter(Boolean),
    exe: nginx ? "/usr/sbin/nginx" : "/usr/bin/node",
    exeDeleted: false,
    root: "/",
    waitChannel: "do_epoll_wait",
    identity: {
      ready: true,
      user: { id: nginx ? 0 : 1001, name: row.username },
      effectiveUser: { id: nginx ? 0 : 1001, name: row.username },
      savedUser: { id: nginx ? 0 : 1001, name: row.username },
      group: { id: nginx ? 0 : 1001, name: nginx ? "root" : "deploy" },
      effectiveGroup: { id: nginx ? 0 : 1001, name: nginx ? "root" : "deploy" },
      groups: nginx
        ? []
        : [
            { id: 1001, name: "deploy" },
            { id: 27, name: "sudo" },
          ],
      session: row.pid,
      processGroup: row.pid,
    },
    scheduling: {
      ready: true,
      policy: "normal",
      nice: row.nice,
      cpus: "0-1",
      cpuCount: 2,
      hostCpus: 2,
      lastCpu: 1,
      userSeconds: 5400,
      systemSeconds: 1200,
      childrenUserSeconds: 0,
      childrenSystemSeconds: 0,
      ioWaitSeconds: 12,
      voluntarySwitches: 1_204_118,
      involuntarySwitches: 30_771,
      minorFaults: 811_004,
      majorFaults: 212,
    },
    memory: {
      ready: true,
      resident: row.rss,
      anonymous: Math.round(Number(row.rss) * 0.7),
      fileBacked: Math.round(Number(row.rss) * 0.25),
      sharedMemory: Math.round(Number(row.rss) * 0.05),
      peak: Number(row.rss) * 2,
      virtual: row.vms,
      virtualPeak: Number(row.vms) * 1.1,
      data: 120_000_000,
      stack: 135_168,
      text: 80_000_000,
      libraries: 9_000_000,
      locked: 0,
      pageTables: 1_200_000,
      swap: Math.round(Number(row.rss) * 0.04),
      proportional: Math.round(Number(row.rss) * 0.8),
      unique: Math.round(Number(row.rss) * 0.66),
      rollupReady: true,
      oomScore: nginx ? 2 : 671,
      oomScoreAdj: nginx ? -500 : 0,
      oomReady: true,
    },
    io: {
      ready: true,
      charsRead: 9_000_000_000,
      charsWritten: 3_100_000_000,
      readCalls: 4_400_000,
      writeCalls: 2_900_000,
      readBytes: 220_000_000,
      writeBytes: 1_800_000_000,
      cancelledWriteBytes: 0,
    },
    security: {
      ready: true,
      capabilities: nginx ? ["CAP_NET_BIND_SERVICE", "CAP_SETUID", "CAP_SETGID"] : [],
      allCapabilities: false,
      boundingAll: true,
      noNewPrivs: !nginx,
      seccomp: nginx ? "off" : "filter",
      seccompFilters: nginx ? 0 : 1,
      label: nginx ? "unconfined" : "",
    },
    signals: {
      ready: true,
      caught: nginx
        ? ["SIGHUP", "SIGINT", "SIGQUIT", "SIGUSR1", "SIGUSR2", "SIGTERM", "SIGCHLD", "SIGWINCH"]
        : ["SIGINT", "SIGTERM", "SIGUSR2"],
      ignored: ["SIGPIPE"],
      blocked: [],
      pending: [],
    },
    namespaces: [
      { kind: "pid", own: false },
      { kind: "net", own: false },
      { kind: "mnt", own: false },
    ],
    cgroup: nginx
      ? { path: "/system.slice/nginx.service", memoryLimit: 1073741824, memoryCurrent: 46137344 }
      : { path: "/user.slice/user-1001.slice/user@1001.service/app.slice/pm2-deploy.service" },
    limits: [
      { name: "Max cpu time", soft: "unlimited", hard: "unlimited", unit: "seconds" },
      { name: "Max open files", soft: nginx ? "524288" : "1024", hard: "524288", unit: "files" },
      { name: "Max processes", soft: "31616", hard: "31616", unit: "processes" },
      { name: "Max locked memory", soft: "8388608", hard: "8388608", unit: "bytes" },
    ],
    files: {
      ready: true,
      total: nginx ? 38 : 1020,
      files: nginx ? 9 : 14,
      sockets: nginx ? 24 : 990,
      pipes: 2,
      devices: 3,
      other: nginx ? 0 : 11,
      deleted: nginx ? 0 : 1,
      entries: [
        { fd: 0, kind: "device", target: "/dev/null" },
        { fd: 1, kind: "pipe", target: "pipe:[28812]" },
        { fd: 2, kind: "pipe", target: "pipe:[28813]" },
        { fd: 3, kind: "socket", target: "socket:[44120]" },
        nginx
          ? { fd: 4, kind: "file", target: "/var/log/nginx/access.log" }
          : { fd: 4, kind: "file", target: "/srv/api/logs/app.log", deleted: true },
        {
          fd: 5,
          kind: "file",
          target: nginx ? "/var/log/nginx/error.log" : "/srv/api/logs/app.log.1",
        },
        { fd: 6, kind: "other", target: "anon_inode:[eventpoll]" },
      ],
    },
    libraries: nginx
      ? [
          { path: "/usr/lib/x86_64-linux-gnu/libssl.so.3", deleted: true },
          { path: "/usr/lib/x86_64-linux-gnu/libcrypto.so.3", deleted: true },
          { path: "/usr/lib/x86_64-linux-gnu/libc.so.6" },
          { path: "/usr/lib/x86_64-linux-gnu/libpcre2-8.so.0" },
          { path: "/usr/lib/x86_64-linux-gnu/libz.so.1" },
        ]
      : [
          { path: "/usr/lib/x86_64-linux-gnu/libc.so.6" },
          { path: "/usr/lib/x86_64-linux-gnu/libstdc++.so.6" },
        ],
    connections: [
      { proto: "tcp", local: "10.0.0.5:3000", remote: "10.0.0.9:51234", state: "established" },
      { proto: "tcp", local: "10.0.0.5:3000", remote: "10.0.0.9:51240", state: "established" },
      { proto: "tcp", local: "127.0.0.1:48812", remote: "127.0.0.1:5432", state: "established" },
      { proto: "tcp", local: "10.0.0.5:3000", remote: "203.0.113.7:40112", state: "time_wait" },
    ],
    connectionsTotal: 4,
    environment: [
      "DATABASE_URL=postgres://api:hunter2@127.0.0.1/api",
      "HOME=/home/deploy",
      "NODE_ENV=production",
      "PATH=/usr/local/bin:/usr/bin:/bin",
      "PORT=3000",
    ],
    environmentReadable: true,
    threads: [
      { tid: row.pid, name: row.name, state: "sleeping", cpuSeconds: 4200, lastCpu: 1 },
      {
        tid: row.pid + 1,
        name: nginx ? "nginx" : "V8 Worker",
        state: "running",
        cpuSeconds: 1800,
        lastCpu: 0,
      },
      {
        tid: row.pid + 2,
        name: nginx ? "nginx" : "libuv-worker",
        state: "sleeping",
        cpuSeconds: 600,
        lastCpu: 1,
      },
    ],
    threadsTotal: 3,
  }
}

const systemdLink = {
  pid: 1,
  name: "systemd",
  cmdline: "/sbin/init",
  username: "root",
  state: "sleeping",
  cpuPercent: 0,
  cpuReady: true,
  rss: 12582912,
  createTime: earlier,
}

/** A process's recent windows, as the sampler keeps them. */
export const history = Array.from({ length: 30 }, (_, i) => ({
  at: new Date(Date.now() - (30 - i) * 4000).toISOString(),
  cpu: 30 + (i % 5) * 4,
  rss: 268435456 + i * 1048576,
  read: 0,
  write: 4096 * i,
}))

export const pm2 = {
  available: true,
  daemons: [
    {
      account: "deploy",
      home: "/home/deploy",
      dumpSavedAt: earlier,
      savedApps: ["api", "worker"],
      startupUnit: "pm2-deploy.service",
    },
  ],
  processes: [
    {
      id: 0,
      daemonId: "deploy",
      logsAvailable: true,
      name: "api",
      namespace: "default",
      status: "online",
      pid: 4021,
      cpu: 12.5,
      memory: 268435456,
      restarts: 3,
      unstableRestarts: 0,
      uptimeMs: 3 * 3600_000,
      execMode: "cluster_mode",
      instances: 2,
      scriptPath: "/srv/api/server.js",
      cwd: "/srv/api",
      outLogPath: "/home/deploy/.pm2/logs/api-out.log",
      errLogPath: "/home/deploy/.pm2/logs/api-err.log",
      nodeVersion: "24.0.0",
      user: "deploy",
      watching: false,
      interpreter: "node",
      autorestart: true,
      maxMemoryRestart: 314572800,
      createdAtMs: Date.now() - 86400_000,
      logTimes: true,
    },
    {
      id: 2,
      daemonId: "deploy",
      logsAvailable: true,
      name: "api",
      namespace: "default",
      status: "online",
      pid: 4022,
      cpu: 3.5,
      memory: 201326592,
      restarts: 3,
      unstableRestarts: 0,
      uptimeMs: 3 * 3600_000,
      execMode: "cluster_mode",
      instances: 2,
      scriptPath: "/srv/api/server.js",
      cwd: "/srv/api",
      outLogPath: "/home/deploy/.pm2/logs/api-out.log",
      errLogPath: "/home/deploy/.pm2/logs/api-err.log",
      nodeVersion: "24.0.0",
      user: "deploy",
      watching: false,
      interpreter: "node",
      autorestart: true,
      maxMemoryRestart: 314572800,
      createdAtMs: Date.now() - 86400_000,
      logTimes: true,
    },
    {
      id: 1,
      daemonId: "deploy",
      logsAvailable: true,
      name: "worker",
      namespace: "default",
      status: "errored",
      pid: 0,
      cpu: 0,
      memory: 0,
      restarts: 16,
      unstableRestarts: 15,
      uptimeMs: 0,
      execMode: "fork_mode",
      instances: 1,
      scriptPath: "/srv/worker/index.js",
      cwd: "/srv/worker",
      outLogPath: "/home/deploy/.pm2/logs/worker-out.log",
      errLogPath: "/home/deploy/.pm2/logs/worker-err.log",
      nodeVersion: "24.0.0",
      user: "deploy",
      watching: false,
      autorestart: true,
    },
  ],
}

export const units = {
  available: true,
  units: [
    {
      name: "postgresql.service",
      description: "PostgreSQL RDBMS",
      loadState: "loaded",
      activeState: "failed",
      subState: "failed",
      unitFileState: "enabled",
      enabled: true,
    },
    {
      name: "nginx.service",
      description: "A high performance web server",
      loadState: "loaded",
      activeState: "active",
      subState: "running",
      unitFileState: "enabled",
      enabled: true,
    },
    {
      name: "apt-daily.service",
      description: "Daily apt download activities",
      loadState: "loaded",
      activeState: "inactive",
      subState: "dead",
      unitFileState: "static",
      enabled: true,
    },
  ],
}

export const unitDetail = {
  unit: {
    ...units.units[1],
    mainPid: 812,
    memoryBytes: 8388608,
    tasks: 3,
    activeSince: Math.floor(Date.now() / 1000) - 7200,
    fragmentPath: "/lib/systemd/system/nginx.service",
    result: "success",
    restarts: 0,
  },
  properties: {
    User: "",
    Group: "",
    WorkingDirectory: "",
    Restart: "on-failure",
    CanReload: "yes",
    MemoryMax: "infinity",
    TasksMax: "4915",
    ExecStart: "{ path=/usr/sbin/nginx ; argv[]=/usr/sbin/nginx -g daemon on; master_process on; }",
  },
}

export const timers = {
  available: true,
  timers: [
    {
      unit: "certbot.timer",
      activates: "certbot.service",
      activeState: "active",
      subState: "waiting",
      unitFileState: "enabled",
      enabled: true,
      next: new Date(Date.now() + 5 * 3600_000).toISOString(),
      last: earlier,
    },
    {
      unit: "fstrim.timer",
      activates: "fstrim.service",
      activeState: "inactive",
      subState: "dead",
      unitFileState: "disabled",
      enabled: false,
    },
  ],
}

export const crontab = {
  user: "root",
  source: "crontab -u root",
  raw: "MAILTO=ops@example.com\n# nightly backup\n0 3 * * * /usr/local/bin/backup\n# 0 4 * * * /usr/local/bin/prune\n",
  jobs: [
    {
      line: 3,
      schedule: "0 3 * * *",
      command: "/usr/local/bin/backup",
      comment: "nightly backup",
      raw: "0 3 * * * /usr/local/bin/backup",
      disabled: false,
    },
    {
      line: 4,
      schedule: "0 4 * * *",
      command: "/usr/local/bin/prune",
      raw: "# 0 4 * * * /usr/local/bin/prune",
      disabled: true,
    },
  ],
  env: ["MAILTO=ops@example.com"],
  comments: ["nightly backup"],
}

export const guardedCrontab = {
  ...crontab,
  revision: createHash("sha256").update(crontab.raw).digest("hex"),
  timeZone: "UTC",
}

export async function json(route: Route, body: unknown) {
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
}

/** A failed unit, for the sheet that reads its runs. */
const failedDetail = {
  unit: {
    ...units.units[0],
    mainPid: 0,
    memoryBytes: 0,
    tasks: 0,
    fragmentPath: "/lib/systemd/system/postgresql.service",
    result: "start-limit-hit",
    restarts: 4,
  },
  properties: { Restart: "on-failure", CanReload: "yes", MemoryMax: "infinity", TasksMax: "" },
}

export async function mockHost(page: Page): Promise<LogMocks> {
  const logs: LogMocks = { sockets: [], searches: [] }
  await mockLogSockets(page, logs)
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const method = route.request().method()
    if (answerLogs(route, path, url, logs)) return
    if (path === "/auth/session") return json(route, user)
    if (path === "/system/host") {
      return json(route, {
        hostname: "srv-1",
        platform: "ubuntu",
        platformVersion: "24.04",
        kernelVersion: "6.14.0",
        kernelArch: "x86_64",
        processes: 143,
      })
    }
    if (path === "/system/metrics") {
      return json(route, {
        ts: now,
        cpu: {
          totalPercent: 23.4,
          perCore: [20, 26],
          loadAvg1: 0.42,
          loadAvg5: 0.5,
          loadAvg15: 0.6,
          cores: 2,
          modes: { user: 15, system: 6, iowait: 2, steal: 0, idle: 77 },
        },
        memory: {
          total: 8589934592,
          used: 4294967296,
          free: 1073741824,
          available: 3221225472,
          cached: 2147483648,
          buffers: 0,
          usedPercent: 50,
        },
        swap: { total: 0, used: 0, free: 0, usedPercent: 0 },
        mounts: [],
        net: [],
        uptimeSeconds: 86400 * 3,
        pressure: { supported: true, cpuSome: 1, memSome: 0, ioSome: 0 },
        sockets: { tcpInUse: 40 },
        procs: { running: 11, blocked: 1, total: 143 },
      })
    }
    if (path === "/updates/self") return json(route, { current: "0.6.7", latest: "0.6.7" })
    if (path === "/processes/inventory") return json(route, inventory)
    if (path === "/system/metrics/workloads") return json(route, workloadHistory(url))
    if (path === "/system/metrics/workloads/at") return json(route, workloadsAt(url))
    if (path === "/processes/4021/tree") {
      return json(route, {
        ancestors: [
          {
            pid: 1,
            name: "systemd",
            cmdline: "/sbin/init",
            username: "root",
            state: "sleeping",
            cpuPercent: 0,
            rss: 1048576,
            createTime: earlier,
          },
          {
            pid: 900,
            name: "PM2 v6.0.5: God Daemon",
            cmdline: "PM2 v6.0.5: God Daemon (/home/deploy/.pm2)",
            username: "deploy",
            state: "sleeping",
            cpuPercent: 0.1,
            rss: 52428800,
            createTime: earlier,
          },
        ],
        children: [],
      })
    }
    if (path === "/processes/812/tree") {
      return json(route, {
        ancestors: [systemdLink],
        children: [1, 2, 3, 4].map((n) => ({
          pid: 812 + n,
          name: "nginx",
          cmdline: "nginx: worker process",
          username: "www-data",
          state: "sleeping",
          cpuPercent: n === 1 ? 2.4 : 0.2,
          cpuReady: true,
          rss: 9437184,
          createTime: earlier,
        })),
      })
    }
    if (/^\/processes\/\d+\/tree$/.test(path)) {
      return json(route, { ancestors: [systemdLink], children: [] })
    }
    if (/^\/processes\/\d+\/inspect$/.test(path)) {
      const pid = Number(path.split("/")[2])
      const row = processes.find((p) => p.pid === pid)
      if (!row) return route.fulfill({ status: 404, body: "{}" })
      const read = inspectFor(row)
      if (!row.cmdline) {
        read.files = { ...read.files, ready: false, total: 0, files: 0, deleted: 0, entries: [] }
        read.environment = []
        read.waitChannel = row.state === "zombie" ? "" : read.waitChannel
      }
      return json(route, read)
    }
    if (/^\/processes\/\d+$/.test(path)) {
      const pid = Number(path.split("/")[2])
      const row = processes.find((p) => p.pid === pid)
      if (!row) return route.fulfill({ status: 404, body: "{}" })
      // A kernel thread and a zombie have no executable, directory or
      // descriptors to read.
      const empty = !row.cmdline
      return json(route, {
        ...row,
        ...(empty
          ? { fdReady: false }
          : {
              exe: "/usr/bin/node",
              cwd: "/srv/api",
              fileDescriptors: 1020,
              fdReady: true,
              openFilesLimit: 1024,
            }),
        ioReady: true,
        listening: [],
        ...DETAIL[pid],
        history,
      })
    }
    if (path === "/pm2/") return json(route, pm2)
    if (path === "/systemd/") return json(route, units)
    if (path === "/systemd/timers") return json(route, timers)
    if (path === "/systemd/nginx.service") return json(route, unitDetail)
    if (path === "/systemd/postgresql.service") return json(route, failedDetail)
    if (path === "/cron/users") return json(route, ["root", "deploy"])
    if (path === "/cron/user/root") return json(route, guardedCrontab)
    if (path === "/cron/system") {
      return json(route, [
        {
          user: "",
          source: "/etc/crontab",
          raw: "17 * * * * root cd / && run-parts --report /etc/cron.hourly\n",
          jobs: [
            {
              line: 1,
              schedule: "17 * * * *",
              user: "root",
              command: "cd / && run-parts --report /etc/cron.hourly",
              raw: "17 * * * * root cd / && run-parts --report /etc/cron.hourly",
              disabled: false,
            },
          ],
          env: [],
          comments: [],
        },
      ])
    }
    if (method !== "GET") return json(route, { exitCode: 0 })
    return json(route, [])
  })
  return logs
}
