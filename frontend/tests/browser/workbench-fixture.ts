import type { Page, Route } from "@playwright/test"

/**
 * A server with three backup jobs (one failing, one paused), a coverage report
 * across every kind of thing, the containers the volumes and stacks are drawn
 * from, and four terminal sessions each running something different beside a
 * repository with staged, unstaged, untracked and deleted work, its branches
 * and its open pull requests. Shared by the Backups and terminal Git specs.
 */

const now = Date.now()
const iso = (ms: number) => new Date(ms).toISOString()
const H = 3_600_000
const user = {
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
    lastLoginAt: iso(now),
    createdAt: iso(now),
  },
}
export const run = (id: number, jobId: number, ago: number, status: string, size: number) => ({
  id,
  jobId,
  startedAt: iso(now - ago),
  endedAt: iso(now - ago + 48_000),
  status,
  artifact: `/var/backups/just-dashboard/${jobId}-${id}.tar.zst`,
  sizeBytes: size,
  log:
    status === "failed"
      ? "dumping postgres\nFAILED: pg_dump: connection refused"
      : "archived 1,204 files",
  trigger: "schedule",
  duration: "48s",
})

type Runs = { runs: { id: number; log?: string }[]; running: boolean }

/** The runs as the list answers them: without their logs for a page that asks for none. */
const listedRuns = (url: string, { runs, running }: Runs) => ({
  running,
  runs:
    new URL(url).searchParams.get("log") === "false"
      ? runs.map((run) => ({ ...run, log: undefined }))
      : runs,
})

/** One job's runs, and each run's log as the read of its own it is. */
export async function serveRuns(page: Page, jobId: number, answer: () => Runs) {
  await page.route(
    (url) => url.pathname === `/api/v1/backups/${jobId}/runs`,
    (route) => json(route, listedRuns(route.request().url(), answer())),
  )
  await page.route(
    (url) => /^\/api\/v1\/backups\/runs\/\d+\/log$/.test(url.pathname),
    (route) => {
      const id = Number(new URL(route.request().url()).pathname.split("/").at(-2))
      const run = answer().runs.find((run) => run.id === id)
      return run ? json(route, { log: run.log }) : route.fallback()
    },
  )
}

export const jobs = [
  {
    id: 1,
    revision: 1,
    name: "Nginx configuration",
    sources: ["/etc/nginx"],
    excludes: [],
    targetKind: "local",
    target: { path: "/var/backups/just-dashboard" },
    schedule: "0 3 * * *",
    retention: 7,
    retentionDays: 0,
    enabled: true,
    createdAt: iso(now - 30 * 24 * H),
    hasCredentials: false,
    lastRun: run(70, 1, 3.9 * H, "success", 7_200),
    nextRun: iso(now + 20 * H),
    lastSuccessAt: iso(now - 3.9 * H),
    overdue: false,
    stored: { runs: 7, bytes: 51_500 },
  },
  {
    id: 2,
    revision: 1,
    name: "Databases nightly",
    sources: [],
    excludes: [],
    databaseDumps: [1, 2],
    targetKind: "b2",
    // B2 is reached through its S3 endpoint, which the server will not save a
    // job without, so the edit page holds a job that has none as unsaveable.
    target: {
      bucket: "operator-backups",
      prefix: "db/",
      endpoint: "s3.us-west-004.backblazeb2.com",
    },
    schedule: "30 2 * * *",
    retention: 14,
    retentionDays: 30,
    enabled: true,
    createdAt: iso(now - 20 * 24 * H),
    hasCredentials: true,
    lastRun: run(71, 2, 5 * H, "failed", 0),
    nextRun: iso(now + 19 * H),
    lastSuccessAt: iso(now - 29 * H),
    overdue: false,
    stored: { runs: 12, bytes: 1_850_000_000 },
  },
  {
    id: 3,
    revision: 1,
    name: "n8n data",
    sources: ["/var/lib/docker/volumes/n8n_data/_data"],
    excludes: [],
    pauseContainers: ["n8n"],
    targetKind: "s3",
    target: { bucket: "offsite", region: "eu-central-1" },
    schedule: "0 */6 * * *",
    retention: 10,
    retentionDays: 0,
    enabled: false,
    createdAt: iso(now - 10 * 24 * H),
    hasCredentials: true,
    lastRun: run(60, 3, 50 * H, "success", 220_000_000),
    nextRun: undefined,
    lastSuccessAt: iso(now - 50 * H),
    overdue: false,
    stored: { runs: 10, bytes: 2_100_000_000 },
  },
]
const runsFor = (id: number) =>
  Array.from({ length: 14 }, (_, i) =>
    run(
      100 + i,
      id,
      (i + 1) * 24 * H,
      id === 2 && (i === 0 || i === 4) ? "failed" : "success",
      1000 * (i + 1),
    ),
  )
const res = (
  kind: string,
  id: string,
  name: string,
  detail: string,
  extra: Record<string, unknown> = {},
) => ({
  kind,
  id,
  name,
  detail,
  // What a job for it takes, as the server suggests one: its folders, or a
  // saved connection's native dump. Picking it on a new backup brings these.
  suggest: {
    name,
    sources: (extra.paths as string[] | undefined) ?? [],
    ...(extra.connectionId ? { databaseDumps: [extra.connectionId as number] } : {}),
  },
  coveredBy: [],
  protected: false,
  ...extra,
})
const resources = {
  resources: [
    res(
      "dashboard",
      "dashboard",
      "Just Dashboard",
      "Settings, accounts, saved connections and deployment records",
      { paths: ["/var/lib/just-dashboard"] },
    ),
    res("proxy", "nginx", "Nginx configuration", "/etc/nginx", {
      paths: ["/etc/nginx"],
      protected: true,
      coveredBy: [
        {
          jobId: 1,
          jobName: "Nginx configuration",
          enabled: true,
          state: "backed_up",
          runId: 70,
          lastBackupAt: iso(now - 3.9 * H),
        },
      ],
      lastBackupAt: iso(now - 3.9 * H),
    }),
    res("proxy", "caddy", "Caddy configuration", "/etc/caddy", { paths: ["/etc/caddy"] }),
    // The last attempt failed. The previous dumps remain available.
    res("database", "LOL", "LOL", "postgres · LOL", {
      connectionId: 1,
      configured: true,
      coveredBy: [
        {
          jobId: 2,
          jobName: "Databases nightly",
          enabled: true,
          state: "failed",
          lastBackupAt: iso(now - 29 * H),
        },
      ],
      lastBackupAt: iso(now - 29 * H),
    }),
    res("database", "Main", "Main", "postgres · app", {
      connectionId: 2,
      configured: true,
      coveredBy: [
        {
          jobId: 2,
          jobName: "Databases nightly",
          enabled: true,
          state: "failed",
          lastBackupAt: iso(now - 29 * H),
        },
      ],
      lastBackupAt: iso(now - 29 * H),
    }),
    res("database", "cache", "cache", "redis · 127.0.0.1", { connectionId: 3 }),
    res("volume", "n8n_data", "n8n_data", "Mounted by n8n", {
      paths: ["/var/lib/docker/volumes/n8n_data/_data"],
      coveredBy: [{ jobId: 3, jobName: "n8n data", enabled: false }],
    }),
    res("volume", "LOL-data", "LOL-data", "Mounted by LOL", {
      paths: ["/var/lib/docker/volumes/LOL-data/_data"],
    }),
    res("volume", "trilium-data", "trilium-data", "Mounted by t-trilium", {
      paths: ["/var/lib/docker/volumes/trilium-data/_data"],
    }),
    res("stack", "epgjauto", "epgjauto", "4 services", { paths: ["/home/ubuntu/epgjauto"] }),
    res("stack", "just-dashboard", "just-dashboard", "3 services", {
      paths: ["/home/ubuntu/Just-Dashboard"],
    }),
    res("deployment", "shop", "shop", "/srv/deploy/shop", { paths: ["/srv/deploy/shop"] }),
    res(
      "repository",
      "/home/ubuntu/Just-Dashboard",
      "Just-Dashboard",
      "/home/ubuntu/Just-Dashboard",
      { paths: ["/home/ubuntu/Just-Dashboard"] },
    ),
  ],
  unavailable: {},
}
const containers = [
  ["n8n", "n8nio/n8n:1.110.1", ""],
  ["LOL", "postgres:16", ""],
  ["t-trilium", "ghcr.io/triliumnext/trilium:v0.105.0", ""],
  ["epgjauto-proxy-1", "caddy:2-alpine", "epgjauto"],
  ["epgjauto-db-1", "postgres:16-alpine", "epgjauto"],
  ["epgjauto-app-1", "epgjauto-app", "epgjauto"],
  ["just-dashboard-proxy-1", "caddy:2-alpine", "just-dashboard"],
  ["just-dashboard-backend-1", "just-dashboard-backend:latest", "just-dashboard"],
].map(([name, image, stack], i) => ({
  id: `c${i}`,
  names: [name],
  name,
  image,
  imageId: "",
  command: "",
  state: "running",
  status: "Up",
  createdAt: iso(now),
  uptimeSeconds: 1,
  ports: [],
  labels: {},
  networks: [],
  composeStack: stack || undefined,
  exposure: [],
  // The dashboard's own containers, which a backup must never pause.
  own: stack === "just-dashboard" || undefined,
}))
const sessions = [
  {
    id: "s1",
    title: "Just-Dashboard",
    live: true,
    windows: 3,
    createdAt: iso(now - H),
    attached: 1,
    favourite: true,
    cwd: "/home/ubuntu/Just-Dashboard",
    busy: true,
    working: true,
    current: { id: "w1", name: "claude", busy: true, process: "claude", working: true },
  },
  {
    id: "s2",
    title: "api server",
    live: true,
    windows: 1,
    createdAt: iso(now - 2 * H),
    attached: 0,
    favourite: false,
    cwd: "/srv/deploy/shop",
    busy: true,
    working: false,
    current: { id: "w4", name: "node", busy: true, process: "node" },
  },
  {
    id: "s3",
    title: "db",
    live: true,
    windows: 1,
    createdAt: iso(now - 3 * H),
    attached: 0,
    favourite: false,
    busy: true,
    current: { id: "w5", name: "psql", busy: true, process: "psql" },
  },
  {
    id: "s4",
    title: "ubuntu",
    live: true,
    windows: 1,
    createdAt: iso(now - 4 * H),
    attached: 0,
    favourite: false,
    finishedAt: now - 60_000,
    current: { id: "w6", name: "bash" },
  },
]
const windows: Record<string, object[]> = {
  s1: [
    {
      id: "w1",
      name: "claude",
      index: 0,
      busy: true,
      process: "claude",
      working: true,
      cwd: "/home/ubuntu/Just-Dashboard",
    },
    { id: "w2", name: "vim", index: 1, busy: true, process: "nvim" },
    { id: "w3", name: "bash", index: 2 },
  ],
  s2: [{ id: "w4", name: "node", index: 0, busy: true, process: "node" }],
  s3: [{ id: "w5", name: "psql", index: 0, busy: true, process: "psql" }],
  s4: [{ id: "w6", name: "bash", index: 0 }],
}
const status = {
  repo: {
    name: "Just-Dashboard",
    path: "/home/ubuntu/Just-Dashboard",
    branch: "patch/0.7.0",
    head: "aaaaaaa",
    ahead: 2,
    behind: 0,
    dirty: true,
    detached: false,
  },
  clean: false,
  stashes: 0,
  identity: { name: "Operator" },
  files: [
    {
      path: "frontend/src/app/(dashboard)/backups/page.tsx",
      index: " ",
      worktree: "M",
      label: "modified",
      staged: false,
      unstaged: true,
    },
    {
      path: "frontend/src/components/backups/job-card.tsx",
      index: "?",
      worktree: "?",
      label: "untracked",
      staged: false,
      unstaged: true,
    },
    {
      path: "frontend/src/components/product-logo.tsx",
      index: "M",
      worktree: " ",
      label: "modified",
      staged: true,
      unstaged: false,
    },
    {
      path: "docs/old-notes.md",
      index: " ",
      worktree: "D",
      label: "deleted",
      staged: false,
      unstaged: true,
    },
  ],
}
const diff = `diff --git a/frontend/src/app/(dashboard)/backups/page.tsx b/frontend/src/app/(dashboard)/backups/page.tsx
index 1111111..2222222 100644
--- a/frontend/src/app/(dashboard)/backups/page.tsx
+++ b/frontend/src/app/(dashboard)/backups/page.tsx
@@ -144,20 +144,6 @@ export default function BackupsPage() {
       />
 
-      <StatGrid columns={4}>
-        <StatTile
-          label="Jobs"
-          value={jobs.data ? String(list.length) : "—"}
-        />
-      </StatGrid>
+      <JobCards jobs={list} />
 
       {(findings.length > 0 || list.length > 0) && (
diff --git a/docs/old-notes.md b/docs/old-notes.md
deleted file mode 100644
index 3333333..0000000
--- a/docs/old-notes.md
+++ /dev/null
@@ -1,3 +0,0 @@
-# Old notes
-
-Nothing here any more.
`
const staged = `diff --git a/frontend/src/components/product-logo.tsx b/frontend/src/components/product-logo.tsx
index 4444444..5555555 100644
--- a/frontend/src/components/product-logo.tsx
+++ b/frontend/src/components/product-logo.tsx
@@ -52,6 +52,8 @@ const LOGOS: Record<string, string> = {
   freshrss: "freshrss.svg",
+  git: "git.svg",
   gitea: "gitea.svg",
+  go: "go.svg",
   gotify: "gotify.svg",
`
const untracked = `diff --git a/frontend/src/components/backups/job-card.tsx b/frontend/src/components/backups/job-card.tsx
new file mode 100644
--- /dev/null
+++ b/frontend/src/components/backups/job-card.tsx
@@ -0,0 +1,4 @@
+export function JobCard() {
+  return null
+}
+
`
const repoPath = "/home/ubuntu/Just-Dashboard"
const branch = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  current: false,
  remote: false,
  ahead: 0,
  behind: 0,
  subject: `Work on ${name}`,
  at: iso(now - 2 * H),
  ...extra,
})
const branches = [
  branch("patch/0.7.0", {
    current: true,
    head: status.repo.head,
    ahead: 2,
    upstream: "origin/patch/0.7.0",
  }),
  branch("main", { upstream: "origin/main", behind: 3 }),
  branch("feat/backup-cards", { worktree: "/home/ubuntu/Just-Dashboard-backups" }),
  branch("origin/main", { remote: true, remoteName: "origin", local: "main" }),
  branch("origin/fix/terminal-paste", {
    remote: true,
    remoteName: "origin",
    local: "fix/terminal-paste",
  }),
]
const pull = (
  number: number,
  title: string,
  head: string,
  extra: Record<string, unknown> = {},
) => ({
  number,
  title,
  head,
  headSha: "a".repeat(40),
  base: "patch/0.7.0",
  url: `https://github.com/JustDashboard/Just-Dashboard/pull/${number}`,
  state: "open",
  draft: false,
  author: "operator",
  comments: 0,
  updatedAt: iso(now - number * 60_000),
  ...extra,
})
const pulls = [
  pull(146, "Redesign the backups page around job cards", "patch/0.7.0", {
    checks: "success",
    base: "main",
  }),
  pull(144, "Fix pasting images into split panes", "fix/terminal-paste", { checks: "pending" }),
  pull(141, "Draft: stream deploy logs over one socket", "feat/deploy-stream", {
    draft: true,
    checks: "failure",
  }),
]
const readme = "# Just Dashboard\n\nA control panel for one Linux server.\n"

/**
 * A new backup's pick card by the thing's name. The card is named by its verb
 * and then every word it shows (WCAG 2.5.3), so the name is matched up to the
 * first comma: "Back up LOL" is not "Back up LOL-data".
 */
export const pickName = (name: string) =>
  new RegExp(`^Back up ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(,|$)`)

export type WorkbenchMutation = { method: string; path: string; query: string; body: unknown }

async function json(route: Route, body: unknown) {
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
}
export async function mockWorkbench(page: Page, tab = "git") {
  const mutations: WorkbenchMutation[] = []
  const created: Record<string, unknown>[] = []
  // Every job here has a run 100, so a log is one of the job last listed.
  let listedJob = 0
  await page.addInitScript((tab) => {
    localStorage.setItem(
      "jd.view.state",
      JSON.stringify({ "terminal.rail": true, "terminal.tools": true, "terminal.tools.tab": tab }),
    )
  }, tab)
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const method = route.request().method()
    if (method !== "GET") {
      mutations.push({
        method,
        path,
        query: url.searchParams.toString(),
        body: route.request().postDataJSON(),
      })
    }
    if (path === "/auth/session") return json(route, user)
    // A new job is made of what was sent, as the server answers one, and is
    // then read back like the rest, so making one lands on its page.
    if (path === "/backups/" && method === "POST") {
      const body = route.request().postDataJSON() as Record<string, unknown>
      const made = {
        ...jobs[0],
        ...body,
        id: 4,
        revision: 1,
        hasCredentials: Boolean(body.secrets),
        lastRun: undefined,
        lastSuccessAt: undefined,
        stored: { runs: 0, bytes: 0 },
      }
      delete (made as Record<string, unknown>).secrets
      created.push(made)
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify(made),
      })
    }
    if (path === "/backups/") return json(route, [...jobs, ...created])
    // Trying a destination before it is saved: the place answers.
    if (path === "/backups/test" || /^\/backups\/\d+\/test$/.test(path))
      return json(route, { ok: true })
    if (path === "/backups/runs/recent")
      return json(
        route,
        Object.fromEntries(
          jobs.map((job) => [
            job.id,
            runsFor(job.id).map(({ id, startedAt, status, sizeBytes }) => ({
              id,
              startedAt,
              status,
              sizeBytes,
            })),
          ]),
        ),
      )
    if (path === "/backups/resources") return json(route, resources)
    const m = path.match(/^\/backups\/(\d+)\/runs$/)
    if (m) {
      listedJob = Number(m[1])
      return json(
        route,
        listedRuns(route.request().url(), { runs: runsFor(listedJob), running: false }),
      )
    }
    const log = path.match(/^\/backups\/runs\/(\d+)\/log$/)
    if (log)
      return json(route, {
        log: runsFor(listedJob).find((run) => run.id === Number(log[1]))?.log ?? "",
      })
    const one = path.match(/^\/backups\/(\d+)$/)
    if (one)
      return json(
        route,
        [...jobs, ...created].find((job) => job.id === Number(one[1])),
      )
    if (path === "/docker/containers/") return json(route, containers)
    if (path === "/terminal/")
      return json(route, {
        enabled: true,
        login: { user: "ubuntu", home: "/home/ubuntu", shell: "/bin/bash" },
        folders: [],
        sessions,
      })
    const w = path.match(/^\/terminal\/([^/]+)\/windows$/)
    if (w) return json(route, windows[w[1]] ?? [])
    if (path === "/git/detect")
      return json(route, {
        available: true,
        inRoots: true,
        repo: { path: "/home/ubuntu/Just-Dashboard", name: "Just-Dashboard" },
      })
    if (path === "/git/status") return json(route, status)
    if (path === "/git/diff") {
      const file = url.searchParams.get("file")
      if (file?.endsWith("job-card.tsx")) return json(route, { diff: untracked })
      return json(route, {
        diff: url.searchParams.get("staged")
          ? staged
          : file
            ? (diff
                .split("diff --git")
                .filter(Boolean)
                .map((d) => "diff --git" + d)
                .find((d) => d.includes(file)) ?? "")
            : diff,
      })
    }
    if (path === "/git/branches") return json(route, branches)
    if (path === "/git/remotes")
      return json(route, [
        { name: "origin", fetchUrl: "https://github.com/JustDashboard/Just-Dashboard.git" },
        { name: "personal", fetchUrl: "git@github.com:operator/Just-Dashboard.git" },
      ])
    if (path === "/git/log") return json(route, [{ sha: "a".repeat(40) }])
    if (path === "/git/checkout")
      return json(route, { command: "git checkout", output: "Switched", ok: true })
    if (path === "/git/github/")
      return json(route, { available: true, account: { loggedIn: true, login: "operator" } })
    if (path === "/git/github/pulls") return json(route, pulls)
    if (/^\/git\/github\/pulls\/\d+\/checkout$/.test(path)) return json(route, { ok: true })
    if (path === "/files/list" || path === "/files/")
      return json(route, {
        path: repoPath,
        parent: "/home/ubuntu",
        roots: ["/"],
        entries: [
          {
            name: "README.md",
            path: `${repoPath}/README.md`,
            size: readme.length,
            mode: "-rw-r--r--",
            modeOctal: "0644",
            isDir: false,
            isSymlink: false,
            modified: iso(now - H),
            owner: "ubuntu",
            group: "ubuntu",
            uid: 1000,
            gid: 1000,
          },
        ],
      })
    if (path === "/files/read")
      return json(route, {
        path: `${repoPath}/README.md`,
        content: readme,
        revision: "opened",
        size: readme.length,
        language: "markdown",
        binary: false,
        modeOctal: "0644",
      })
    if (path === "/files/write") return json(route, { revision: "saved" })
    if (path === "/dashboard/update")
      return json(route, {
        version: "0.7.0",
        available: false,
        releases: [],
        history: [],
        breaking: false,
        check: { enabled: true, repo: "a/b", ref: "main" },
        install: { supported: true },
      })
    return json(route, [])
  })
  await page.routeWebSocket("**/api/v1/**", (socket) => {
    if (!/\/terminal\/[^/]+\/attach$/.test(new URL(socket.url()).pathname)) return
    socket.send(
      Buffer.from(
        "\x1b[1;32mubuntu@vps\x1b[0m:\x1b[1;34m~/Just-Dashboard\x1b[0m$ claude\r\n\r\n\x1b[38;5;173m✻\x1b[0m Welcome to Claude Code\r\n\r\n> redesign the backups page\r\n",
      ),
    )
  })
  return { mutations }
}
