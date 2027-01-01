import { type Page } from "@playwright/test"
import { SHOP, mockDatabases, summaryOf, type DatabaseMock } from "./database-fixture"

/**
 * What a database's Version page reads: the releases its server could move
 * to, what the checks before a move found, and the server kept after one.
 */

export const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

type Reply = { status: number; body: unknown }
type Answer = unknown | ((call: number, body: unknown) => unknown)
const isReply = (value: unknown): value is Reply =>
  typeof value === "object" && value !== null && "status" in value && "body" in value

/** What `GET /databases/1` says the server is: the release it answers as. */
export const serverAt = (version: string) =>
  summaryOf(SHOP, { versionNumber: version, version: `PostgreSQL ${version}` })

export const OFFERED = {
  offered: true,
  engine: "postgres",
  label: "PostgreSQL",
  container: "shop-db",
  version: "16",
  image: "postgres:16-alpine",
  volume: "shop-db-data",
  targets: [{ version: "17", image: "postgres:17-alpine" }],
}

const check = (id: string, verdict: string, title: string, detail: string, items?: string[]) => ({
  id,
  verdict,
  title,
  detail,
  ...(items ? { items } : {}),
})

export const CHECKS = [
  check("version", "ok", "Version", "PostgreSQL 16.4 to 17.6."),
  check(
    "extensions",
    "ok",
    "Extensions",
    "Each is created again in the new server at the version its image carries.",
    ["pg_stat_statements 1.10 → 1.11", "pg_trgm 1.6", "hstore 1.8"],
  ),
  check(
    "disk",
    "ok",
    "Disk space",
    "The databases take 46.0 MB. 38.2 GB is free for the new volume and 38.2 GB for the safety dump.",
  ),
  check(
    "names",
    "ok",
    "Containers and volume",
    "The new server takes the name shop-db and its port. The old one is kept, stopped, as shop-db-pg16 with its data until you finish or revert; the new data goes in shop-db-pg17-data.",
    ["shop-db-pg16", "shop-db-pg17-data"],
  ),
  check(
    "libraries",
    "ok",
    "Preloaded libraries",
    "The new image has every library in shared_preload_libraries.",
    ["pg_stat_statements"],
  ),
  check(
    "sessions",
    "warning",
    "Connected sessions",
    "3 sessions are connected now. They are disconnected when the copy starts, the server takes reads only until the new one takes its place, and applications have to reconnect after it.",
  ),
  check(
    "parameters",
    "ok",
    "Parameters",
    "2 parameters set from the Parameters page are carried to the new server.",
    ["work_mem", "log_min_duration_statement"],
  ),
]

export const report = (over: Record<string, unknown> = {}) => ({
  from: "16",
  to: "17",
  server: "16.4",
  target: "17.6",
  image: "postgres:17-alpine",
  bytes: 48_234_496,
  databases: [
    { name: "postgres", bytes: 7_598_639, template: false },
    { name: "shop_main", bytes: 40_635_857, template: false },
  ],
  checks: CHECKS,
  ready: true,
  checkedAt: minutesAgo(1),
  ...over,
})

export const BLOCKED = report({
  ready: false,
  checks: [
    CHECKS[0],
    check(
      "extensions",
      "blocker",
      "Extensions",
      "The new image does not carry these, so their databases cannot be restored on it. Drop them first if they are unused, or upgrade with an image that has them.",
      ["postgis in shop_main"],
    ),
    ...CHECKS.slice(2),
  ],
})

export const KEPT = {
  ...OFFERED,
  offered: false,
  version: "17",
  image: "postgres:17-alpine",
  volume: "shop-db-pg17-data",
  targets: [],
  reason: "Finish or revert the upgrade from 16 first.",
  window: {
    id: 3,
    state: "upgraded",
    engine: "postgres",
    fromVersion: "16",
    toVersion: "17",
    fromImage: "postgres:16-alpine",
    toImage: "postgres:17-alpine",
    container: "shop-db",
    previous: "shop-db-pg16",
    previousState: "exited",
    previousVolume: "shop-db-data",
    volume: "shop-db-pg17-data",
    safetyDump: "shop_main-20261017-091204.dump",
    startedBy: "operator",
    startedAt: minutesAgo(47),
    upgradedAt: minutesAgo(41),
  },
}

export const job = (id: string, kind: string, status: string, title: string) => ({
  id,
  kind: `database.transfer.1.${kind}`,
  title,
  target: "shop",
  status,
  exitCode: 0,
  startedAt: minutesAgo(1),
  endedAt: status === "running" ? undefined : minutesAgo(0),
  startedBy: "operator",
  lines: 4,
})

export const line = (seq: number, stream: string, text: string) => ({
  seq,
  stream,
  text,
  at: minutesAgo(0),
})

export const CHECK_LINES = [
  line(1, "status", "Starting PostgreSQL 17 beside it to see what it carries"),
  line(2, "status", "Reading shop-db and PostgreSQL 17"),
]

export const UPGRADE_LINES = [
  line(1, "status", "Checking shop-db before anything changes"),
  line(2, "status", "Starting PostgreSQL 17 beside it as shop-db-pg17-upgrade"),
  line(3, "status", "Dumping shop_main as a safety copy"),
  line(4, "status", "shop-db takes reads only until the cutover; 3 sessions were disconnected"),
  line(5, "status", "Copying the roles"),
  line(6, "status", "Copying shop_main (38.8 MB)"),
  line(7, "stdout", "shop_main: 21.4 MB copied"),
]

/** A job read while it runs, as many times as `running` says, then as ended with its result line. */
export const jobThatEnds =
  (
    id: string,
    kind: string,
    title: string,
    lines: unknown[],
    result: unknown,
    done = () => {},
    running = 1,
  ) =>
  (call: number) => {
    if (call < running) return { job: job(id, kind, "running", title), lines }
    done()
    return {
      job: job(id, kind, "succeeded", title),
      lines: [...lines, line(99, "result", JSON.stringify(result))],
    }
  }

/** The section's fixture, with the upgrade's routes and the jobs answered over it. */
export async function mockUpgrade(
  page: Page,
  answers: Record<string, Answer>,
  options: DatabaseMock = {},
) {
  const mock = await mockDatabases(page, options)
  const calls = new Map<string, number>()
  const sent: { request: string; body: unknown }[] = []
  const seen: string[] = []
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const method = route.request().method()
    const key = `${method} ${path}`
    seen.push(key)
    let body: unknown
    if (method !== "GET") {
      body = route.request().postDataJSON()
      sent.push({ request: key, body })
    }
    if (!Object.hasOwn(answers, key)) return route.fallback()
    const call = calls.get(key) ?? 0
    calls.set(key, call + 1)
    const answer = answers[key]
    const value =
      typeof answer === "function"
        ? (answer as (call: number, body: unknown) => unknown)(call, body)
        : answer
    if (isReply(value)) return route.fulfill({ status: value.status, json: value.body })
    return route.fulfill({ json: value }).catch(() => undefined)
  })
  return { ...mock, sent, seen }
}
