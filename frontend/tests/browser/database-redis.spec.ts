import { replaceEditorDocument } from "./monaco-document"
import { expect, test, type Page, type Route } from "@playwright/test"
import { expectTextFits } from "./text-fit"
import { choosePageView, openPageViews } from "./page-views"
import { hold, mockDatabases, type DatabaseMock } from "./database-fixture"
import { expectOnlyPane, head, headMenu, paneBar, showPane } from "./database-workbench"
import { expectPressBox, expectPressBoxes } from "./press-box"
import { stillFrame } from "./risen"

/**
 * Redis — and Valkey, KeyDB, Dragonfly: the key browser, the console and the
 * performance readings, against a server mocked in the browser.
 *
 * The mock is a small keyspace that answers the Redis routes the way their
 * contract writes them (cursors as opaque strings, members by presence, a
 * verdict before a command), and records every request. The tests are the
 * claims the pages make that a wrong page would silently break: which
 * database is on screen, that a save keeps the expiry, that a typo is never
 * "no expiry", that a cursor goes back with every digit, that nothing is
 * removed before it is counted and confirmed, and that a control the role or
 * the server cannot honour is not drawn.
 */

const KEYS = "/databases/4/data"
const CONSOLE = "/databases/4/query"
const PERFORMANCE = "/databases/4/performance"

/** An unsigned 64-bit cursor: every digit past 2^53 is lost in a JavaScript number. */
const BIG_CURSOR = "18446744073709551615"

type Bytes = string | { base64: string }

type FakeKey = {
  type: string
  ttl?: number
  /** A string's value. */
  value?: Bytes
  /** Hash fields, list elements, set members. */
  rows?: { field?: Bytes; value?: Bytes; score?: number | string; index?: number; ttl?: number }[]
  entries?: { id: string; fields: [string, string][] }[]
  /** A stream's consumer groups, as `GET /keys/stream` lists them. */
  groups?: unknown[]
  /** What those groups were handed and have not acknowledged. */
  pending?: unknown[]
  /** A JSON document, as text. */
  json?: string
  /** Non-root matches as raw JSON, preserving the document's digits. */
  jsonPaths?: Record<string, string>
  /** How many it really holds, where that is more than the rows given. */
  length?: number
}

type Call = { method: string; path: string; query: URLSearchParams; body: unknown }

type RedisMock = DatabaseMock & {
  /** `service.control` without `destructive`: a role that may write and not remove. */
  limited?: boolean
  keys?: Record<string, FakeKey>
  /** The database the connection string names. */
  db?: number
  features?: Record<string, boolean>
  server?: Record<string, unknown>
  /** Keys handed over per page of a scan. */
  pageSize?: number
  /** The walk of the tree stops short on its first call. */
  treeInTwo?: boolean
  /** Paths that answer 502 until `heal()` is called. */
  failing?: RegExp
  /** Apply the first JSON write but drop its response. */
  loseFirstJsonReply?: boolean
  /** What `classify` says of a command, by its first word. */
  verdicts?: Record<string, Record<string, unknown>>
  slowlog?: unknown[]
  clients?: unknown[]
  documented?: boolean
  /**
   * Keep an idle clock per key as the server does: a listing, a read of the
   * members and a read of the facts each reset it, and the facts say how long
   * it had run. A key nothing has read has been idle for 2,283 seconds.
   */
  idleClock?: boolean
}

const DEFAULT_KEYS: Record<string, FakeKey> = {
  "session:1": { type: "string", value: '{"user":1}', ttl: 3600 },
  "session:2": { type: "string", value: "plain", ttl: 3600 },
  "user:1:profile": {
    type: "hash",
    rows: [
      { field: "name", value: "Ada" },
      { field: "plan", value: "pro" },
      { field: "", value: "empty field" },
    ],
    length: 1200,
  },
  "user:1:roles": { type: "set", rows: [{ value: "admin" }, { value: "member" }] },
  "user:2:profile": { type: "hash", rows: [{ field: "name", value: "Grace" }] },
  leaderboard: {
    type: "zset",
    rows: [
      { value: "ann", score: 10 },
      { value: "bob", score: 10 },
      { value: "cyd", score: "inf" },
    ],
  },
  queue: { type: "list", rows: [{ value: "first" }, { value: "second" }, { value: "third" }] },
  "stream:orders": {
    type: "stream",
    entries: [
      { id: "1790882554510-0", fields: [["order", "1"]] },
      { id: "1790882554510-1", fields: [["order", "2"]] },
    ],
  },
  "binary:blob": { type: "string", value: { base64: "//4AAQ==" } },
}

const glob = (pattern: string) =>
  new RegExp(
    `^${pattern
      .replace(/[.+^${}()|\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".")}$`,
  )

function lengthOf(key: FakeKey) {
  if (key.length !== undefined) return key.length
  if (key.type === "string") return typeof key.value === "string" ? key.value.length : 4
  if (key.type === "stream") return key.entries?.length ?? 0
  return key.rows?.length ?? 0
}

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
}

const refuse = (route: Route, status: number, code: string, message: string) =>
  json(route, { error: { code, message } }, status)

/**
 * Routes the Redis API of connection 4 over the section's fixture. Returns the
 * keyspace (the tests read it back to see what a write did) and every request
 * made, in order.
 */
async function mockRedis(page: Page, options: RedisMock = {}) {
  const keys: Record<string, FakeKey> = structuredClone(options.keys ?? DEFAULT_KEYS)
  const calls: Call[] = []
  let loseJsonReply = options.loseFirstJsonReply
  const state = { failing: options.failing as RegExp | undefined, polls: 0 }
  const touched = new Map<string, number>()
  const db = options.db ?? 0

  await mockDatabases(page, options)
  if (options.limited) {
    await page.route("**/api/v1/auth/session", (route) =>
      json(route, {
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read", "service.control"],
        user: {
          id: 2,
          username: "limited",
          displayName: "Limited",
          avatarVersion: 0,
          role: "limited",
          totpEnabled: true,
          disabled: false,
          mustChangePassword: false,
          lastLoginAt: "2026-10-01T09:00:00Z",
          createdAt: "2026-10-01T09:00:00Z",
        },
      }),
    )
  }

  /** How long the key's clock had run, read before the read that resets it. */
  const idleOf = (name: string) => {
    const at = touched.get(name)
    touched.set(name, Date.now())
    return at === undefined ? 2283 : Math.floor((Date.now() - at) / 1000)
  }

  const listed = (pattern: string, type: string | null) =>
    Object.entries(keys)
      .filter(([name, key]) => glob(pattern).test(name) && (!type || key.type === type))
      .map(([name, key]) => ({
        key: name,
        type: key.type,
        ttl: key.ttl ?? -1,
        size: lengthOf(key),
      }))

  // Registered after the fixture's catch-all, so it is consulted first; what
  // it does not know falls back to the fixture.
  await page.route("**/api/v1/databases/4/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace(/^\/api\/v1\/databases\/4/, "")
    const method = request.method()
    const query = url.searchParams
    const body = request.postData() ? JSON.parse(request.postData() ?? "null") : undefined
    calls.push({ method, path, query, body })
    if (state.failing?.test(path)) {
      return refuse(route, 502, "connect_failed", "the server did not answer")
    }

    const named = () => query.get("key") ?? ""
    const total = Object.keys(keys).length

    if (method === "GET" && path === "/redis/server") {
      return json(route, {
        flavor: "redis",
        version: "7.4.1",
        redisVersion: "7.4.1",
        mode: "standalone",
        features: {
          databases: true,
          scanType: true,
          memoryUsage: true,
          objectEncoding: true,
          objectIdleTime: true,
          objectFreq: false,
          unlink: true,
          copy: true,
          keepTtl: true,
          hashFieldTtl: false,
          streams: true,
          json: false,
          search: false,
          timeSeries: false,
          commandDocs: true,
          slowlog: true,
          latency: true,
          config: true,
          acl: true,
          clientList: true,
          monitor: true,
          pubsub: true,
          functions: true,
          aof: true,
          ...options.features,
        },
        modules: [],
        role: "primary",
        db,
        databases: 16,
        uptimeSeconds: 86_400,
        sampledAtMs: Date.now(),
        keyspace: [
          { db, keys: total, expires: 2, avgTtlMs: 3_600_000 },
          { db: 7, keys: 41, expires: 0, avgTtlMs: 0 },
        ],
        memory: { used: 8_000_000, rss: 12_000_000, peak: 9_000_000, max: 0, policy: "noeviction" },
        persistence: {
          loading: false,
          dir: "/data",
          file: "dump.rdb",
          rdb: {
            schedule: "3600 1 300 100",
            lastSaveAt: "2026-10-01T08:00:00Z",
            changesSinceSave: 12,
            inProgress: false,
            lastStatus: "ok",
            lastDurationSeconds: 1,
          },
          aof: { supported: true, enabled: true, rewriteInProgress: false, fsync: "everysec" },
        },
        replication: { role: "primary", offset: 0, replicas: [] },
        sections: [],
        ...options.server,
      })
    }

    if (method === "GET" && path === "/stats") {
      state.polls += 1
      return json(route, {
        server: {
          counters: {
            total_commands_processed: state.polls * 600,
            instantaneous_ops_per_sec: 200,
            keyspace_hits: state.polls * 90,
            keyspace_misses: state.polls * 10,
            used_memory: 8_000_000,
            used_memory_rss: 12_000_000,
            maxmemory: 0,
            connected_clients: 3,
            blocked_clients: 0,
            keys: total,
            expires: 2,
            total_net_input_bytes: state.polls * 1000,
            total_net_output_bytes: state.polls * 4000,
            expired_keys: 0,
            evicted_keys: 0,
          },
          flavor: "redis",
          version: "7.4.1",
          role: "primary",
          mode: "standalone",
          sampledAtMs: Date.now(),
        },
      })
    }

    if (method === "GET" && path === "/keys") {
      const all = listed(query.get("pattern") ?? "*", query.get("type"))
      const size = options.pageSize ?? 200
      const cursor = query.get("cursor") ?? "0"
      if (cursor !== "0" && cursor !== BIG_CURSOR) {
        return refuse(route, 400, "bad_request", `unknown cursor ${cursor}`)
      }
      const from = cursor === "0" ? 0 : size
      const page = cursor === "0" ? all.slice(0, size) : all.slice(from)
      for (const entry of page) touched.set(entry.key, Date.now())
      const more = cursor === "0" && all.length > size
      return json(route, {
        keys: page,
        cursor: more ? BIG_CURSOR : "0",
        done: !more,
        db: Number(query.get("db") ?? db),
        total,
      })
    }

    if (method === "GET" && path === "/keys/tree") {
      const prefix = query.get("prefix") ?? ""
      const all = listed(query.get("pattern") ?? "*", query.get("type")).filter((entry) =>
        entry.key.startsWith(prefix),
      )
      const second = query.get("cursor") === BIG_CURSOR
      const half = Math.ceil(all.length / 2)
      const part =
        options.treeInTwo && !prefix ? (second ? all.slice(half) : all.slice(0, half)) : all
      const folders = new Map<
        string,
        { count: number; keyCount: number; types: Record<string, number> }
      >()
      const direct: typeof all = []
      const types: Record<string, number> = {}
      for (const entry of part) {
        types[entry.type] = (types[entry.type] ?? 0) + 1
        const rest = entry.key.slice(prefix.length)
        const cut = rest.indexOf(":")
        if (cut < 0) {
          direct.push(entry)
          continue
        }
        const name = rest.slice(0, cut)
        const folder = folders.get(name) ?? { count: 0, keyCount: 0, types: {} }
        folder.count += 1
        if (!rest.slice(cut + 1).includes(":")) folder.keyCount += 1
        folder.types[entry.type] = (folder.types[entry.type] ?? 0) + 1
        folders.set(name, folder)
      }
      const complete = !(options.treeInTwo && !prefix) || second
      return json(route, {
        db: Number(query.get("db") ?? db),
        delimiter: ":",
        prefix,
        folders: [...folders.entries()].map(([name, folder]) => ({
          name,
          prefix: `${prefix}${name}:`,
          pattern: `${prefix}${name}:*`,
          count: folder.count,
          keyCount: folder.keyCount,
          folders: folder.count - folder.keyCount,
          types: folder.types,
        })),
        // Listing a key reads its size, which the server counts as a use of it.
        keys: direct.map((entry) => (touched.set(entry.key, Date.now()), entry)),
        keyCount: direct.length,
        count: part.length,
        types,
        scanned: part.length,
        cursor: complete ? "0" : BIG_CURSOR,
        complete,
        total,
        elapsedMs: 2,
      })
    }

    if (method === "GET" && path === "/keys/meta") {
      const key = keys[named()]
      if (!key) return refuse(route, 404, "key_not_found", "that key does not exist")
      const ttl = key.ttl ?? -1
      return json(route, {
        key: named(),
        db: Number(query.get("db") ?? db),
        type: key.type,
        ttl,
        pttl: ttl < 0 ? -1 : ttl * 1000,
        length: lengthOf(key),
        memory: 136,
        ...(options.features?.objectEncoding === false
          ? { unavailable: { encoding: "Dragonfly 2.0.0 has no OBJECT ENCODING." } }
          : { encoding: "listpack" }),
        idleSeconds: options.idleClock ? idleOf(named()) : 4,
      })
    }

    if (method === "GET" && path === "/keys/members") {
      const key = keys[named()]
      if (!key) return refuse(route, 404, "key_not_found", "that key does not exist")
      touched.set(named(), Date.now())
      const ttl = key.ttl ?? -1
      const base = {
        key: named(),
        db: Number(query.get("db") ?? db),
        type: key.type,
        ttl,
        pttl: ttl < 0 ? -1 : ttl * 1000,
        length: lengthOf(key),
        rows: [] as unknown[],
        cursor: "0",
        done: true,
      }
      if (key.type === "string") {
        return json(route, { ...base, string: { value: key.value, offset: 0 } })
      }
      if (key.type === "ReJSON-RL") {
        // As the server sends it: the document is part of the answer's own text.
        const at = query.get("path") ?? "$"
        const match = at === "$" ? key.json : key.jsonPaths?.[at]
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: `{"key":${JSON.stringify(named())},"db":${base.db},"type":"ReJSON-RL","ttl":-1,"pttl":-1,"length":0,"rows":[],"json":{"path":${JSON.stringify(at)},"matches":[${match ?? ""}],"bytes":${match?.length ?? 0}},"cursor":"0","done":true}`,
        })
      }
      if (key.type === "stream") {
        return json(route, { ...base, rows: key.entries ?? [] })
      }
      const match = query.get("match")
      const rows = (key.rows ?? [])
        .map((row, index) => (key.type === "list" ? { ...row, index } : row))
        // A server with per-field expiry says each field's, -1 for none.
        .map((row) =>
          key.type === "hash" && options.features?.hashFieldTtl
            ? { ...row, ttl: row.ttl ?? -1 }
            : row,
        )
        .filter((row) => !match || glob(match).test(String(row.field ?? row.value)))
      // In pages, as the server hands a large key over: the cursor is where the next starts.
      const size = Number(query.get("count") ?? 100)
      const from = Number(query.get("cursor") ?? 0)
      const more = rows.length > from + size
      return json(route, {
        ...base,
        rows: rows.slice(from, from + size),
        cursor: more ? String(from + size) : "0",
        done: !more,
      })
    }

    if (method === "POST" && path === "/keys/value") {
      const write = body as Record<string, unknown>
      const name = write.key as string
      const type = (write.type as string) ?? "string"
      if (write.create && keys[name]) {
        return refuse(route, 409, "key_exists", "a key of that name already exists")
      }
      const key = (keys[name] ??= { type: type === "json" ? "ReJSON-RL" : type, rows: [] })
      if (typeof write.ttl === "number") key.ttl = write.ttl
      if (type === "string") key.value = write.value as Bytes
      if (type === "hash") {
        key.rows = (key.rows ?? []).filter(
          (row) => row.field !== write.field && row.field !== write.replace,
        )
        key.rows.push({ field: write.field as string, value: write.value as string })
      }
      if (type === "set" || type === "zset") {
        const identity = (member: unknown) => JSON.stringify(member)
        key.rows = (key.rows ?? []).filter(
          (row) =>
            identity(row.value) !== identity(write.value) &&
            identity(row.value) !== identity(write.replace),
        )
        key.rows.push({
          value: write.value as Bytes,
          score: write.score as number | string | undefined,
        })
      }
      if (type === "list") {
        const rows = key.rows ?? []
        const index = write.index as number | undefined
        if (
          index !== undefined &&
          write.expect !== undefined &&
          rows[index]?.value !== write.expect
        ) {
          return refuse(route, 409, "conflict", "the list changed since it was read")
        }
        if (index === undefined) {
          if (write.position === "head") rows.unshift({ value: write.value as string })
          else rows.push({ value: write.value as string })
        } else if (write.insert) rows.splice(index, 0, { value: write.value as string })
        else rows[index] = { value: write.value as string }
        key.rows = rows
      }
      if (type === "json") {
        const path = write.path as string | undefined
        if (!path || path === "$") key.json = write.value as string
        else {
          key.jsonPaths ??= {}
          key.jsonPaths[path] = write.value as string
        }
        if (loseJsonReply) {
          loseJsonReply = false
          return route.abort("connectionreset")
        }
      }
      return json(route, { ok: true })
    }
    if (method === "POST" && path === "/keys/expire") {
      const write = body as { key: string; ttl?: number }
      if (keys[write.key]) keys[write.key].ttl = write.ttl
      return json(route, { ok: true, pttl: (write.ttl ?? 0) * 1000 })
    }
    if (method === "POST" && path === "/keys/persist") {
      const write = body as { key: string }
      if (keys[write.key]) keys[write.key].ttl = -1
      return json(route, { ok: true, pttl: -1 })
    }
    if (method === "POST" && path === "/keys/rename") {
      const write = body as { key: string; to: string; overwrite?: boolean }
      if (keys[write.to] && !write.overwrite) {
        return refuse(route, 409, "key_exists", "a key of that name already exists")
      }
      keys[write.to] = keys[write.key]
      delete keys[write.key]
      return json(route, { ok: true })
    }
    if (method === "DELETE" && path === "/keys") {
      const gone = body as { key?: string; member?: Bytes }
      if (gone.key && "member" in gone) {
        const key = keys[gone.key]
        key.rows = (key.rows ?? []).filter(
          (row) => (key.type === "hash" ? row.field : row.value) !== gone.member,
        )
        if (key.length) key.length -= 1
      } else if (gone.key) delete keys[gone.key]
      return json(route, { removed: 1 })
    }
    if (method === "POST" && path === "/keys/bulk") {
      const bulk = body as { pattern: string; type?: string; action: string; dryRun?: boolean }
      const hit = listed(bulk.pattern, bulk.type ?? null)
      if (!bulk.dryRun && bulk.action === "delete") for (const entry of hit) delete keys[entry.key]
      if (!bulk.dryRun && bulk.action === "persist")
        for (const entry of hit) keys[entry.key].ttl = -1
      return json(route, {
        action: bulk.action,
        dryRun: Boolean(bulk.dryRun),
        db,
        pattern: bulk.pattern,
        matched: hit.length,
        affected: bulk.dryRun ? 0 : hit.length,
        complete: true,
        cursor: "0",
        sample: hit.slice(0, 20).map((entry) => entry.key),
        total,
        elapsedMs: 3,
      })
    }
    if (method === "GET" && path === "/keys/stream") {
      return json(route, { key: named(), db, length: 2, groups: keys[named()]?.groups ?? [] })
    }
    if (method === "POST" && path === "/keys/stream/groups") {
      const asked = body as { key: string; group: string; id: string }
      const groups = (keys[asked.key].groups ??= [])
      groups.push({ name: asked.group, lastDeliveredId: asked.id, pending: 0, consumers: [] })
      return json(route, { ok: true })
    }
    if (method === "GET" && path === "/keys/stream/pending") {
      return json(route, { entries: keys[named()]?.pending ?? [], cursor: "0", done: true })
    }
    if (method === "POST" && path === "/keys/stream/trim") return json(route, { removed: 1 })

    if (method === "POST" && path === "/redis/classify") {
      const command = String((body as { command: string }).command)
      const word = command.trim().split(/\s+/)[0].toUpperCase()
      const verdict = {
        name: word,
        class: "read",
        admin: false,
        slow: false,
        known: true,
        reasons: [] as string[],
        requires: ["service.control"],
        allowed: true,
        ...options.verdicts?.[word],
      }
      return json(route, verdict)
    }
    if (method === "POST" && (path === "/keys/field/expire" || path === "/keys/field/persist")) {
      const asked = body as { field: string; ttl?: number; at?: number }
      const pttl = path.endsWith("persist")
        ? -1
        : asked.ttl !== undefined
          ? asked.ttl * 1000
          : (asked.at ?? 0) - Date.now()
      return json(route, { ok: true, fields: [{ field: asked.field, pttl }] })
    }
    if (method === "POST" && path === "/keys/stream/claim") {
      const asked = body as { ids?: string[]; auto?: boolean }
      return json(route, {
        // Everything idle long enough, for an automatic claim.
        claimed: asked.ids ?? (asked.auto ? ["1790882554510-0"] : []),
        deleted: [],
        cursor: "0-0",
        done: true,
      })
    }
    if (method === "POST" && path === "/redis/command") {
      const command = String((body as { command: string }).command)
      const [word, name] = command.trim().split(/\s+/)
      const reply =
        // One code per field asked about: 1 is "done".
        ["HEXPIRE", "HPEXPIREAT", "HPERSIST"].includes(word.toUpperCase())
          ? { type: "array", items: [{ type: "integer", value: 1 }] }
          : word.toUpperCase() === "XCLAIM"
            ? { type: "array", items: [{ type: "string", value: "1-0" }] }
            : word.toUpperCase() === "GET"
              ? keys[name]
                ? { type: "string", value: keys[name].value }
                : { type: "nil" }
              : word.toUpperCase() === "DEL"
                ? { type: "integer", value: 1 }
                : { type: "status", value: "OK" }
      if (word.toUpperCase() === "DEL") delete keys[name]
      return json(route, {
        name: word.toUpperCase(),
        class: options.verdicts?.[word.toUpperCase()]?.class ?? "read",
        admin: false,
        slow: false,
        known: true,
        reasons: [],
        db,
        ms: 0.4,
        reply,
        truncated: false,
      })
    }
    if (method === "GET" && path === "/redis/commands") {
      const ref = (name: string, group: string, kind: string, summary: string, syntax: string) => ({
        name,
        group,
        ...(options.documented === false ? {} : { summary, syntax, since: "1.0.0" }),
        arity: -2,
        flags: [],
        categories: [],
        class: kind,
        admin: false,
      })
      return json(route, {
        flavor: "redis",
        version: "7.4.1",
        documented: options.documented !== false,
        commands: [
          ref("GET", "string", "read", "Returns the string value of a key.", "key"),
          ref("GETDEL", "string", "dangerous", "Returns a key's value and deletes it.", "key"),
          ref("HGETALL", "hash", "read", "Returns all fields and values in a hash.", "key"),
          ref(
            "SET",
            "string",
            "write",
            "Sets the string value of a key.",
            "key value [EX seconds]",
          ),
          ref("DEL", "generic", "dangerous", "Deletes one or more keys.", "key [key ...]"),
          ref("SUBSCRIBE", "pubsub", "blocked", "Listens for messages.", "channel [channel ...]"),
        ],
      })
    }

    if (method === "GET" && path === "/redis/commandstats") {
      return json(route, {
        commands: [
          { command: "SET", calls: 60_000, usec: 90_000, usecPerCall: 1.5, failed: 0, rejected: 0 },
          { command: "KEYS", calls: 3, usec: 30_000, usecPerCall: 10_000, failed: 0, rejected: 0 },
          { command: "GET", calls: 90_000, usec: 45_000, usecPerCall: 0.5, failed: 2, rejected: 0 },
        ],
        totalCalls: 150_003,
        totalUsec: 165_000,
        sampledAtMs: Date.now(),
      })
    }
    if (method === "GET" && path === "/redis/latency") {
      return json(route, {
        supported: true,
        enabled: false,
        thresholdMs: 0,
        events: [],
        reason: "The latency monitor is off.",
      })
    }
    if (method === "GET" && path === "/redis/clients") {
      return json(route, {
        clients: options.clients ?? [
          {
            id: 7,
            addr: "10.0.0.5:51000",
            name: "worker",
            user: "default",
            ageSeconds: 600,
            idleSeconds: 2,
            db: 0,
            command: "BLPOP",
            flags: "b",
            subscriptions: 0,
            inTransaction: false,
            outputMemory: 0,
            totalMemory: 20_000,
            self: false,
          },
          {
            id: 9,
            addr: "10.0.0.1:40000",
            name: "",
            user: "default",
            ageSeconds: 0,
            idleSeconds: 0,
            db: 0,
            command: "CLIENT LIST",
            flags: "N",
            subscriptions: 0,
            inTransaction: false,
            outputMemory: 0,
            totalMemory: 30_000,
            self: true,
          },
        ],
      })
    }
    if (method === "POST" && path === "/redis/clients/kill") return json(route, { ok: true })
    if (method === "GET" && path === "/redis/slowlog") {
      return json(route, {
        supported: true,
        thresholdUs: 10_000,
        maxLen: 128,
        length: (options.slowlog ?? SLOW).length,
        entries: options.slowlog ?? SLOW,
      })
    }
    if (method === "POST" && path === "/redis/slowlog/reset") return json(route, { ok: true })
    if (method === "POST" && path === "/redis/save") {
      return json(route, { ok: true, status: "Background saving started" })
    }
    if (method === "GET" && path === "/redis/analysis") {
      const group = (name: string, n: number, memory: number) => ({
        name,
        keys: n,
        memory,
        estimatedKeys: n * 2,
        estimatedMemory: memory * 2,
      })
      return json(route, {
        db: Number(query.get("db") ?? db),
        delimiter: ":",
        sampledAtMs: Date.now(),
        elapsedMs: 40,
        total: 2000,
        sampled: Number(query.get("sample")),
        complete: false,
        scale: 2,
        timedOut: false,
        memory: 400_000,
        estimatedMemory: 800_000,
        usedMemory: 8_000_000,
        types: [group("hash", 300, 250_000), group("string", 700, 150_000)],
        namespaces: [group("user", 600, 300_000), group("session", 400, 100_000)],
        topKeys: [
          {
            key: "user:1:profile",
            type: "hash",
            memory: 90_000,
            ttl: -1,
            size: 1200,
            encoding: "hashtable",
          },
        ],
        expiry: [
          group("none", 600, 300_000),
          group("hour", 0, 0),
          group("day", 400, 100_000),
          group("week", 0, 0),
          group("later", 0, 0),
        ],
        encodings: [group("hash:hashtable", 1, 90_000)],
      })
    }
    if (method === "GET" && path === "/redis/pubsub") {
      return json(route, { channels: [{ name: "orders.created", subscribers: 2 }], patterns: 0 })
    }
    if (method === "POST" && path === "/redis/publish") return json(route, { receivers: 2 })

    return route.fallback()
  })

  return {
    keys,
    calls,
    /** The requests made to one path, as `METHOD path?query`. */
    asked: (path: string) => calls.filter((call) => call.path === path),
    /** The paths that were failing answer again. */
    heal: () => {
      state.failing = undefined
    },
  }
}

const SLOW = [
  {
    id: 3,
    at: "2026-10-01T08:59:00Z",
    durationUs: 25_000,
    command: "KEYS",
    // The whole line as the server kept it: the command's own word comes first.
    args: ["KEYS", "*"],
    client: "10.0.0.5:51000",
    clientName: "worker",
  },
]

/** A stream whose group has left an entry pending with one consumer for ten minutes. */
const PENDING: Record<string, FakeKey> = {
  "stream:orders": {
    ...DEFAULT_KEYS["stream:orders"],
    groups: [
      {
        name: "workers",
        lastDeliveredId: "1790882554510-1",
        pending: 1,
        consumers: [
          { name: "alice", pending: 1, idleMs: 600_000 },
          { name: "bob", pending: 0, idleMs: 1000 },
        ],
      },
    ],
    pending: [{ id: "1790882554510-0", consumer: "alice", idleMs: 600_000, deliveries: 2 }],
  },
}

/** The stream's consumer groups, with its pending entries unfolded. */
async function openPending(page: Page) {
  await page.goto(`${KEYS}?key=stream%3Aorders`)
  await page
    .locator("[data-slot=redis-key]")
    .getByRole("button", { name: /^Consumer groups/ })
    .click()
  await page.locator("[data-slot=redis-key]").getByText("Pending entries").click()
}

const rail = (page: Page) => page.locator("[data-slot=redis-key-rail]")
const pane = (page: Page) => page.locator("[data-slot=redis-key]")
const where = (page: Page) => new URL(page.url()).pathname + new URL(page.url()).search

test.describe("keys", () => {
  test("the picker starts on the database the connection string names, and no request names one until the reader does", async ({
    page,
  }) => {
    const redis = await mockRedis(page, { db: 3 })
    await page.goto(KEYS)

    // The old browser showed db0 selected over the keys of whichever database
    // the connection was made to.
    await expect(page.getByRole("button", { name: "database: db3" })).toHaveText("db3")
    // Whole, beside the rail's other controls: it was cut to its first letter.
    await expect
      .poll(() =>
        page
          .getByRole("button", { name: "database: db3" })
          .getByText("db3", { exact: true })
          .evaluate((name) => name.scrollWidth <= name.clientWidth),
      )
      .toBe(true)
    await expect(rail(page).getByRole("button", { name: /^session/ })).toBeVisible()
    for (const call of redis.asked("/keys/tree")) expect(call.query.has("db")).toBe(false)

    // Database 0 can be reached, and is asked for by its number.
    await page.getByRole("button", { name: "database: db3" }).click()
    await expect(page.getByRole("option", { name: /^db3/ })).toContainText("connects here")
    await expect(page.getByRole("option", { name: /^db7/ })).toContainText("41 keys")
    await page.getByRole("option", { name: /^db0/ }).click()
    await expect(page).toHaveURL(/[?&]db=0(&|$)/)
    await expect.poll(() => redis.asked("/keys/tree").at(-1)?.query.get("db")).toBe("0")
  })

  test("sixteen databases are found by keyboard: the box has the keys as it opens, the arrows choose from it", async ({
    page,
  }) => {
    const redis = await mockRedis(page, { db: 3 })
    await page.goto(KEYS)
    const picker = page.getByRole("button", { name: "database: db3" })
    await picker.focus()
    await page.keyboard.press("Enter")

    // Past a dozen the list is searched, and the search is where the keys land.
    const find = page.getByRole("combobox", { name: "Find a database" })
    await expect(find).toBeFocused()
    await page.keyboard.type("1")
    const options = page.getByRole("listbox").getByRole("option")
    await expect(options).toHaveText([
      /^db1(?!\d)/,
      /^db10/,
      /^db11/,
      /^db12/,
      /^db13/,
      /^db14/,
      /^db15/,
    ])
    await page.keyboard.press("ArrowDown")
    await expect(find).toBeFocused()
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true")
    await page.keyboard.press("Enter")
    await expect(page).toHaveURL(/[?&]db=10(&|$)/)
    await expect.poll(() => redis.asked("/keys/tree").at(-1)?.query.get("db")).toBe("10")
    // Closed, the keys are back on the control that opened it.
    await expect(page.getByRole("button", { name: "database: db10" })).toBeFocused()
  })

  test("the tree is the server's namespaces, read a level at a time, and a walk that stopped says how far it got", async ({
    page,
  }) => {
    const redis = await mockRedis(page, { treeInTwo: true })
    await page.goto(KEYS)

    const progress = rail(page).locator("[data-slot=redis-scan-progress]")
    await expect(progress).toHaveText("Scanned 5 of about 9")
    // Nothing below the top has been read: a level is asked for when opened.
    expect(redis.asked("/keys/tree").every((call) => !call.query.has("prefix"))).toBe(true)

    await rail(page).getByRole("button", { name: "Scan more" }).click()
    await expect(progress).toHaveText("Scanned all 9 keys")
    // The cursor of the walk went back as it came.
    expect(redis.asked("/keys/tree").at(-1)?.query.get("cursor")).toBe(BIG_CURSOR)
    // The two calls' counts were added, namespace by namespace.
    await expect(rail(page).getByRole("button", { name: /^user/ })).toContainText("3")

    await rail(page).getByRole("button", { name: /^user/ }).click()
    await expect.poll(() => redis.asked("/keys/tree").at(-1)?.query.get("prefix")).toBe("user:")
    await rail(page).getByRole("button", { name: /^1/ }).click()
    await expect(rail(page).getByRole("button", { name: "Open user:1:profile" })).toBeVisible()
    // The type chips carry the walk's counts.
    await expect(rail(page).getByRole("button", { name: /^Hash/ })).toContainText("2")
  })

  // A defect that shipped once, before the rebuild: security-regressions.spec.ts
  // points here rather than keeping a second copy of its own.
  test("Redis scan cursors retain all unsigned 64-bit digits in requests", async ({ page }) => {
    const redis = await mockRedis(page, { pageSize: 4 })
    await page.goto(KEYS)
    // "List" is a type of key too: the arrangement is the one in its own group.
    await rail(page)
      .getByRole("group", { name: "Arrangement" })
      .getByRole("button", { name: "List" })
      .click()

    const cursors = () => redis.asked("/keys").map((call) => call.query.get("cursor"))
    await expect(rail(page).getByRole("button", { name: /^Open / })).toHaveCount(4)
    await expect.poll(cursors).toEqual(["0"])
    await expect(rail(page).locator("[data-slot=redis-scan-progress]")).toHaveText(
      "4 of about 9 keys",
    )

    // 2^64 − 1 as a JavaScript number is 18446744073709552000: another cursor.
    await rail(page).getByRole("button", { name: "Scan more" }).click()
    await expect.poll(cursors).toEqual(["0", BIG_CURSOR])
    await expect(rail(page).getByRole("button", { name: /^Open / })).toHaveCount(9)
    await expect(rail(page).getByRole("button", { name: "Scan more" })).toHaveCount(0)

    // Refresh starts the scan again from its beginning.
    await rail(page).getByRole("button", { name: "Refresh the keys" }).click()
    await expect.poll(cursors).toEqual(["0", BIG_CURSOR, "0"])
  })

  test("the key and its database are in the address: a reload opens the same key and Back the one before", async ({
    page,
  }) => {
    await mockRedis(page, { db: 3 })
    await page.goto(KEYS)
    await rail(page).getByRole("button", { name: "Open leaderboard" }).click()
    await expect(pane(page).getByRole("heading", { name: "leaderboard" })).toBeVisible()
    // The address names the database too, so the link is the same key anywhere.
    await expect(page).toHaveURL(/db=3/)
    await expect(page).toHaveURL(/key=leaderboard/)

    await rail(page).getByRole("button", { name: "Open queue" }).click()
    await expect(pane(page).getByRole("heading", { name: "queue" })).toBeVisible()

    await page.reload()
    await expect(pane(page).getByRole("heading", { name: "queue" })).toBeVisible()
    await page.goBack()
    await expect(pane(page).getByRole("heading", { name: "leaderboard" })).toBeVisible()
    await page.goForward()
    await expect(pane(page).getByRole("heading", { name: "queue" })).toBeVisible()
  })

  test("saving a string sends the value and no expiry, and what was typed survives opening another key", async ({
    page,
  }) => {
    const redis = await mockRedis(page)
    await page.goto(`${KEYS}?key=session%3A2`)

    const value = pane(page).getByRole("textbox", { name: "The value, as text" })
    await expect(value).toHaveValue("plain")
    await expect(pane(page).getByRole("button", { name: "Save", exact: true })).toBeDisabled()
    await value.fill("changed")
    await expect(pane(page).getByText("Unsaved changes")).toBeVisible()

    // Another key and back: the draft was not dropped.
    await rail(page).getByRole("button", { name: "Open queue" }).click()
    await expect(pane(page).getByRole("heading", { name: "queue" })).toBeVisible()
    await page.goBack()
    await expect(pane(page).getByRole("textbox", { name: "The value, as text" })).toHaveValue(
      "changed",
    )

    await pane(page).getByRole("button", { name: "Save", exact: true }).click()
    await expect(pane(page).getByText("Unsaved changes")).toHaveCount(0)
    // No `ttl` in the body: the server keeps the key's expiry across a write.
    expect(redis.asked("/keys/value").at(-1)?.body).toEqual({
      key: "session:2",
      type: "string",
      value: "changed",
    })
    expect(redis.keys["session:2"].ttl).toBe(3600)
  })

  test("a value that is not text opens as bytes and is never offered to a text box", async ({
    page,
  }) => {
    const redis = await mockRedis(page)
    await page.goto(`${KEYS}?key=binary%3Ablob`)

    await expect(pane(page).getByText("Bytes, not text")).toBeVisible()
    await expect(pane(page).getByRole("button", { name: "Hex", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await expect(pane(page).getByRole("button", { name: "Text", exact: true })).toBeDisabled()
    await expect(pane(page).getByRole("button", { name: "JSON", exact: true })).toBeDisabled()
    await expect(pane(page).getByRole("group", { name: "The value's bytes" })).toContainText(
      "ff fe 00 01",
    )

    // Edited as bytes, it goes back as bytes.
    await pane(page).getByRole("button", { name: "Edit bytes" }).click()
    await pane(page).getByRole("textbox", { name: "The value's bytes, as hex" }).fill("ff fe 00 02")
    await pane(page).getByRole("button", { name: "Save", exact: true }).click()
    await expect
      .poll(() => redis.asked("/keys/value").at(-1)?.body)
      .toEqual({
        key: "binary:blob",
        type: "string",
        value: { base64: "//4AAg==" },
      })
  })

  test("text a box would rewrite is read as bytes, and lines that end in CR LF are saved as they were", async ({
    page,
  }) => {
    const redis = await mockRedis(page, {
      keys: {
        ctl: { type: "string", value: "\u0000\u0001\u0002" },
        crlf: { type: "string", value: "one\r\ntwo\r\n" },
      },
    })
    // Valid UTF-8, and nothing a text box would show or hand back.
    await page.goto(`${KEYS}?key=ctl`)
    await expect(pane(page).getByText("Control characters, read as bytes")).toBeVisible()
    await expect(pane(page).getByRole("button", { name: "Text", exact: true })).toBeDisabled()
    await expect(pane(page).getByRole("group", { name: "The value's bytes" })).toContainText(
      "00 01 02",
    )

    // A box turns every CR LF into a line feed; the save puts them back.
    await page.goto(`${KEYS}?key=crlf`)
    const value = pane(page).getByRole("textbox", { name: "The value, as text" })
    await expect(value).toHaveValue("one\ntwo\n")
    await expect(pane(page).getByText("CR LF line endings")).toBeVisible()
    await expect(pane(page).getByRole("button", { name: "Save", exact: true })).toBeDisabled()
    await value.fill("one\ntwo\nthree\n")
    await pane(page).getByRole("button", { name: "Save", exact: true }).click()
    await expect
      .poll(() => redis.asked("/keys/value").at(-1)?.body)
      .toEqual({ key: "crlf", type: "string", value: "one\r\ntwo\r\nthree\r\n" })
  })

  test("an expiry typed wrong is refused and nothing is sent; removing one is its own control", async ({
    page,
  }) => {
    const redis = await mockRedis(page)
    await page.goto(`${KEYS}?key=session%3A1`)

    await pane(page)
      .getByRole("button", { name: /^Expiry: / })
      .click()
    const editor = page.locator("[data-slot=popover-content]")
    // Each of these cleared the expiry in the old box: `Number(text) || -1`.
    for (const typed of ["soon", "0", "60 sec"]) {
      await editor.getByLabel("Time to live").fill(typed)
      await editor.getByRole("button", { name: "Set expiry" }).click()
      await expect(editor.getByText(/Seconds, or a span|at least one second/)).toBeVisible()
    }
    await editor.getByLabel("Time to live").fill("")
    await editor.getByRole("button", { name: "Set expiry" }).click()
    await expect(editor.getByText("Type how long the key should live.")).toBeVisible()
    expect(redis.asked("/keys/expire")).toEqual([])
    expect(redis.asked("/keys/persist")).toEqual([])

    await editor.getByLabel("Time to live").fill("5m")
    await editor.getByRole("button", { name: "Set expiry" }).click()
    await expect
      .poll(() => redis.asked("/keys/expire").at(-1)?.body)
      .toEqual({
        key: "session:1",
        ttl: 300,
      })
    // The reading is the server's, read again — not the number that was typed.
    await expect(pane(page).getByRole("button", { name: /^Expiry: (5m|4m)/ })).toBeVisible()

    await pane(page)
      .getByRole("button", { name: /^Expiry: / })
      .click()
    await page
      .locator("[data-slot=popover-content]")
      .getByRole("button", { name: "Remove expiry" })
      .click()
    await expect.poll(() => redis.asked("/keys/persist").at(-1)?.body).toEqual({ key: "session:1" })
    await expect(pane(page).getByRole("button", { name: /^Expiry: No expiry/ })).toBeVisible()
  })

  test("a role that may write and not remove is offered no removal", async ({ page }) => {
    await mockRedis(page, { limited: true })
    await page.goto(`${KEYS}?key=user%3A1%3Aprofile`)

    await expect(pane(page).getByRole("button", { name: "Rename", exact: true })).toBeVisible()
    await expect(pane(page).getByRole("button", { name: "Add field" })).toBeVisible()
    // `DELETE /keys` asks for the destructive capability, for a key and for a member.
    await expect(pane(page).getByRole("button", { name: "Delete key" })).toHaveCount(0)
    await expect(pane(page).getByRole("button", { name: /^Remove / })).toHaveCount(0)
    // Bulk delete and expire ask for it too; removing expiries does not.
    await rail(page).getByRole("button", { name: "More key actions" }).click()
    await page.getByRole("menuitem", { name: "Bulk actions…" }).click()
    // One thing this role can do is a fact, not a choice of one.
    await expect(page.getByRole("dialog")).toContainText("Their expiries are removed")
    await expect(page.getByRole("dialog").getByRole("radio")).toHaveCount(0)
  })

  for (const [what, options] of [
    ["a reader", { viewer: true }],
    ["a protected connection", { rows: { 4: { readOnly: true } } }],
  ] as const) {
    test(`${what} is drawn nothing that writes`, async ({ page }) => {
      await mockRedis(page, options)
      await page.goto(`${KEYS}?key=user%3A1%3Aprofile`)

      await expect(pane(page).getByRole("heading", { name: "user:1:profile" })).toBeVisible()
      await expect(pane(page).getByText("Ada")).toBeVisible()
      for (const name of ["New key", "Add field", "Rename", "Delete key"]) {
        await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0)
      }
      await expect(page.getByRole("button", { name: /^(Edit|Remove) / })).toHaveCount(0)
      // The expiry is a reading, not a control.
      await expect(pane(page).getByRole("button", { name: /^Expiry: / })).toHaveCount(0)
      await expect(pane(page).getByText("No expiry")).toBeVisible()
      await rail(page).getByRole("button", { name: "More key actions" }).click()
      await expect(page.getByRole("menuitem", { name: "Bulk actions…" })).toHaveCount(0)
    })
  }

  test("a hash says how many fields it has, renames in one step and removes the empty field as a member", async ({
    page,
  }) => {
    const redis = await mockRedis(page)
    await page.goto(`${KEYS}?key=user%3A1%3Aprofile`)

    // Three rows are loaded; the key holds 1,200.
    await expect(pane(page).locator("[data-slot=redis-member-count]")).toHaveText("1,200 fields")
    await expect(pane(page).getByText("1,200 fields").first()).toBeVisible()

    // A value edited on its row.
    await pane(page).getByRole("button", { name: "Edit the value of plan" }).click()
    const value = pane(page).getByRole("textbox", { name: "the value of plan" })
    await value.fill("enterprise")
    await value.press("Enter")
    await expect
      .poll(() => redis.asked("/keys/value").at(-1)?.body)
      .toEqual({
        key: "user:1:profile",
        type: "hash",
        field: "plan",
        value: "enterprise",
      })

    // A field's name changed: the old one is replaced, not left beside it.
    await pane(page).getByRole("row").filter({ hasText: "Ada" }).hover()
    await pane(page).getByRole("button", { name: "Edit name" }).click()
    await page.getByRole("dialog").getByLabel("Field").fill("full name")
    await page.getByRole("dialog").getByRole("button", { name: "Save field" }).click()
    await expect
      .poll(() => redis.asked("/keys/value").at(-1)?.body)
      .toEqual({
        key: "user:1:profile",
        type: "hash",
        field: "full name",
        value: "Ada",
        replace: "name",
      })
    await expect(pane(page).getByRole("row").filter({ hasText: "full name" })).toBeVisible()

    // The field whose name is empty is a member: its removal names it, and
    // can never be read as "remove the key".
    await pane(page).getByRole("row").filter({ hasText: "empty field" }).hover()
    await pane(page).getByRole("button", { name: "Remove the empty field" }).click()
    await expect(page.getByRole("dialog")).toContainText("user:1:profile")
    await page.getByRole("dialog").getByRole("button", { name: "Remove field" }).click()
    await expect
      .poll(() => redis.asked("/keys").at(-1)?.body)
      .toEqual({
        key: "user:1:profile",
        type: "hash",
        member: "",
      })
    expect(redis.keys["user:1:profile"]).toBeDefined()
  })

  test("a dialog put away with Escape opens again on what was typed; Cancel is what discards it", async ({
    page,
  }) => {
    const redis = await mockRedis(page)
    await page.goto(`${KEYS}?key=user%3A1%3Aprofile`)
    const dialog = page.getByRole("dialog")

    await pane(page).getByRole("button", { name: "Add field" }).click()
    await dialog.getByLabel("Field", { exact: true }).fill("email")
    await dialog.getByLabel("Value", { exact: true }).fill("ada@example.com")
    // The old dialogs dropped their fields on Escape and on a click outside.
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await pane(page).getByRole("button", { name: "Add field" }).click()
    await expect(dialog.getByLabel("Field", { exact: true })).toHaveValue("email")
    await expect(dialog.getByLabel("Value", { exact: true })).toHaveValue("ada@example.com")

    await dialog.getByRole("button", { name: "Cancel" }).click()
    await expect(dialog).toHaveCount(0)
    await pane(page).getByRole("button", { name: "Add field" }).click()
    await expect(dialog.getByLabel("Field", { exact: true })).toHaveValue("")
    expect(redis.asked("/keys/value")).toEqual([])
  })

  test("a list edit carries what was seen, and adding at a position inserts", async ({ page }) => {
    const redis = await mockRedis(page)
    await page.goto(`${KEYS}?key=queue`)

    await pane(page).getByRole("button", { name: "Edit element 1" }).first().click()
    const field = pane(page).getByRole("textbox", { name: "element 1" })
    await field.fill("2nd")
    await field.press("Enter")
    await expect
      .poll(() => redis.asked("/keys/value").at(-1)?.body)
      .toEqual({
        key: "queue",
        type: "list",
        index: 1,
        value: "2nd",
        expect: "second",
      })

    await pane(page).getByRole("row").filter({ hasText: "first" }).hover()
    await pane(page).getByRole("button", { name: "Insert an element before element 0" }).click()
    await page.getByRole("dialog").getByLabel("Element", { exact: true }).fill("zeroth")
    await page.getByRole("dialog").getByRole("button", { name: "Add element" }).click()
    // `insert`, so nothing is overwritten; `expect`, so a list that moved refuses.
    await expect
      .poll(() => redis.asked("/keys/value").at(-1)?.body)
      .toEqual({
        key: "queue",
        type: "list",
        index: 0,
        insert: true,
        value: "zeroth",
        expect: "first",
      })
    await expect(pane(page).getByRole("row")).toHaveCount(5)
    expect(redis.keys.queue.rows?.map((row) => row.value)).toEqual([
      "zeroth",
      "first",
      "2nd",
      "third",
    ])
  })

  test("sorted-set members that share a score are two rows", async ({ page }) => {
    await mockRedis(page)
    await page.goto(`${KEYS}?key=leaderboard`)
    // Rows used to be keyed by score, and these two were one.
    await expect(pane(page).getByRole("row").filter({ hasText: "ann" })).toBeVisible()
    await expect(pane(page).getByRole("row").filter({ hasText: "bob" })).toBeVisible()
    await expect(pane(page).getByRole("button", { name: "Edit the score of cyd" })).toHaveText(
      "inf",
    )
  })

  test("a read that fails says so and tries again; a key that is gone says it is gone", async ({
    page,
  }) => {
    const redis = await mockRedis(page, { failing: /^\/keys\/tree$/ })
    await page.goto(KEYS)
    await expect(rail(page).getByRole("alert")).toContainText("The server did not answer")
    redis.heal()
    await rail(page).getByRole("button", { name: "Try again" }).click()
    await expect(rail(page).getByRole("button", { name: "Open leaderboard" })).toBeVisible()

    await page.goto(`${KEYS}?key=expired%3Akey`)
    await expect(page.getByText("This key is gone")).toBeVisible()
    await page.getByRole("button", { name: "Back to the keys" }).click()
    await expect(page.locator("[data-slot=redis-keyspace]")).toBeVisible()
    // The page says so at once; the address follows it.
    await expect.poll(() => where(page)).not.toContain("key=")
  })

  test("a failed re-read leaves the keys on screen", async ({ page }) => {
    const redis = await mockRedis(page)
    await page.goto(KEYS)
    await expect(rail(page).getByRole("button", { name: "Open leaderboard" })).toBeVisible()

    await page.route("**/api/v1/databases/4/keys/tree**", (route) =>
      route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "connect_failed", message: "gone away" } }),
      }),
    )
    await rail(page).getByRole("button", { name: "Refresh the keys" }).click()
    await expect(rail(page).locator("[data-slot=redis-scan-progress]")).toContainText(
      "the last read failed",
    )
    await expect(rail(page).getByRole("button", { name: "Open leaderboard" })).toBeVisible()
    expect(redis.asked("/keys/tree").length).toBeGreaterThan(0)
  })

  test("bulk delete counts first and names the count; every key is not a bulk action", async ({
    page,
  }) => {
    const redis = await mockRedis(page)
    await page.goto(KEYS)
    await rail(page).getByRole("button", { name: "More key actions" }).click()
    await page.getByRole("menuitem", { name: "Bulk actions…" }).click()
    const dialog = page.getByRole("dialog")

    // The whole database is emptied from Settings, with its name typed.
    await dialog.getByLabel("Pattern").fill("*")
    await expect(dialog.getByText("That pattern is every key")).toBeVisible()
    await dialog.getByRole("button", { name: "Count", exact: true }).click()
    await expect(dialog.locator("[data-slot=redis-bulk-count]")).toContainText("9 keys match")
    await expect(dialog.getByRole("button", { name: /^Delete/ })).toHaveCount(0)

    await dialog.getByLabel("Pattern").fill("session:*")
    // A changed pattern has not been counted: there is nothing to delete yet.
    await expect(dialog.getByRole("button", { name: /^Delete/ })).toHaveCount(0)
    await dialog.getByRole("button", { name: "Count", exact: true }).click()
    await expect(dialog.locator("[data-slot=redis-bulk-count]")).toContainText("2 keys match")
    await expect(dialog.locator("[data-slot=redis-bulk-count]")).toContainText("session:1")
    expect(
      redis.asked("/keys/bulk").every((call) => (call.body as { dryRun?: boolean }).dryRun),
    ).toBe(true)
    expect(Object.keys(redis.keys)).toContain("session:1")

    await dialog.getByRole("button", { name: "Delete 2 keys…" }).click()
    // The bulk dialog is still in the page while it closes: the confirmation is the one named for the count.
    const confirm = page.getByRole("dialog", { name: "Delete 2 keys" })
    await expect(confirm).toContainText("Delete 2 keys")
    await expect(confirm).toContainText("session:*")
    await confirm.getByRole("button", { name: "Delete 2 keys", exact: true }).click()
    await expect(page.getByText("2 keys deleted")).toBeVisible()
    expect(redis.asked("/keys/bulk").at(-1)?.body).toEqual({
      pattern: "session:*",
      action: "delete",
    })
    expect(Object.keys(redis.keys)).not.toContain("session:1")
    await expect(rail(page).getByRole("button", { name: /^session/ })).toHaveCount(0)
  })

  test("a new key is made by its type and never over an existing one", async ({ page }) => {
    const redis = await mockRedis(page)
    await page.goto(KEYS)
    await rail(page).getByRole("button", { name: "New key" }).click()
    const dialog = page.getByRole("dialog")
    // JSON is not offered: this server has no JSON commands.
    await expect(dialog.getByRole("button", { name: /^JSON/ })).toHaveCount(0)

    await dialog.getByRole("button", { name: /^Hash/ }).click()
    await dialog.getByLabel("Key name").fill("queue")
    await dialog.getByLabel("First field").fill("a")
    await dialog.getByLabel("Its value").fill("1")
    await dialog.getByLabel("Expires in").fill("never")
    await expect(dialog.getByRole("button", { name: "Create key" })).toBeDisabled()
    await dialog.getByLabel("Expires in").fill("1h")
    await dialog.getByRole("button", { name: "Create key" }).click()
    await expect(dialog.getByText("A key named queue already exists")).toBeVisible()
    expect(redis.keys.queue.type).toBe("list")

    await dialog.getByLabel("Key name").fill("user:9:profile")
    await dialog.getByRole("button", { name: "Create key" }).click()
    await expect(pane(page).getByRole("heading", { name: "user:9:profile" })).toBeVisible()
    expect(redis.asked("/keys/value").at(-1)?.body).toEqual({
      key: "user:9:profile",
      type: "hash",
      create: true,
      ttl: 3600,
      field: "a",
      value: "1",
    })
  })

  test("renaming onto a name that is taken is refused, as the hint says", async ({ page }) => {
    const redis = await mockRedis(page)
    await page.goto(`${KEYS}?key=queue`)
    await pane(page).getByRole("button", { name: "Rename", exact: true }).click()
    const dialog = page.getByRole("dialog")
    // The old hint said the existing key "is overwritten"; the server refuses.
    await expect(dialog.getByText("Refused if a key of that name exists.")).toBeVisible()
    await dialog.getByLabel("New name").fill("leaderboard")
    await dialog.getByRole("button", { name: "Rename", exact: true }).click()
    await expect(dialog.getByText("A key named leaderboard already exists")).toBeVisible()
    expect(redis.keys.leaderboard.type).toBe("zset")

    await dialog.getByLabel("New name").fill("queue:jobs")
    await dialog.getByRole("button", { name: "Rename", exact: true }).click()
    await expect(pane(page).getByRole("heading", { name: "queue:jobs" })).toBeVisible()
    expect(redis.asked("/keys/rename").at(-1)?.body).toEqual({ key: "queue", to: "queue:jobs" })
  })

  test("JSON is offered where the server has it, and a number keeps every digit", async ({
    page,
  }) => {
    await mockRedis(page, {
      features: { json: true },
      keys: {
        "doc:1": { type: "ReJSON-RL", json: '{"id":12345678901234567890,"tags":["a"]}' },
      },
    })
    await page.goto(`${KEYS}?key=doc%3A1`)
    await expect(rail(page).getByRole("button", { name: /^JSON/ })).toBeVisible()
    // 12345678901234567890 read through JSON.parse is 12345678901234567000.
    await expect(pane(page).locator("[data-slot=redis-json-tree]")).toContainText(
      "12345678901234567890",
    )
  })

  test("a fact the server cannot give says why instead of reading as nothing", async ({ page }) => {
    await mockRedis(page, {
      features: { objectEncoding: false },
      summaries: { 4: { flavor: "dragonfly", flavorLabel: "Dragonfly", versionNumber: "2.0.0" } },
    })
    await page.goto(`${KEYS}?key=queue`)
    await expect(pane(page).getByRole("heading", { name: "queue" })).toBeVisible()
    await pane(page).getByRole("button", { name: "Why encoding is not known" }).hover()
    await expect(page.getByRole("tooltip")).toContainText("Dragonfly 2.0.0 has no OBJECT ENCODING.")
  })

  test("formatting a JSON string changes its spacing and none of its digits", async ({ page }) => {
    // A 64-bit id, a decimal with a trailing zero and an exponent: `JSON.parse`
    // and `JSON.stringify` would write back 12345678901234567000, 1.1 and 1000.
    const stored = '{"id":12345678901234567890,"price":1.10,"n":1e3}'
    const redis = await mockRedis(page, { keys: { big: { type: "string", value: stored } } })
    await page.goto(`${KEYS}?key=big`)

    await pane(page).getByRole("button", { name: "Format" }).click()
    await expect(pane(page).getByText("Unsaved changes")).toBeVisible()
    await pane(page).getByRole("button", { name: "Save", exact: true }).click()
    await expect
      .poll(() => (redis.asked("/keys/value").at(-1)?.body as { value?: string })?.value)
      .toBe('{\n  "id": 12345678901234567890,\n  "price": 1.10,\n  "n": 1e3\n}')

    // And back: minified, it is the value it was, byte for byte.
    await pane(page).getByRole("button", { name: "Minify" }).click()
    await pane(page).getByRole("button", { name: "Save", exact: true }).click()
    await expect
      .poll(() => (redis.asked("/keys/value").at(-1)?.body as { value?: string })?.value)
      .toBe(stored)
  })

  test("removing expiries in bulk is asked about once more, like the other two", async ({
    page,
  }) => {
    const redis = await mockRedis(page)
    await page.goto(KEYS)
    await rail(page).getByRole("button", { name: "More key actions" }).click()
    await page.getByRole("menuitem", { name: "Bulk actions…" }).click()
    const dialog = page.getByRole("dialog", { name: "Bulk actions" })
    await dialog.getByLabel("Pattern").fill("session:*")
    await dialog.getByRole("radio", { name: "Remove expiries" }).click()
    await dialog.getByRole("button", { name: "Count", exact: true }).click()
    await expect(
      dialog.getByText("The next step names the count and asks once more."),
    ).toBeVisible()

    // The command says what it does, and pressing it changes nothing yet.
    await dialog.getByRole("button", { name: "Remove the expiry of 2 keys…" }).click()
    const confirm = page.getByRole("dialog", { name: "Remove the expiry of 2 keys" })
    await expect(confirm).toContainText("this cannot be undone")
    expect(
      redis.asked("/keys/bulk").every((call) => (call.body as { dryRun?: boolean }).dryRun),
    ).toBe(true)
    expect(redis.keys["session:1"].ttl).toBe(3600)

    await confirm.getByRole("button", { name: "Cancel" }).click()
    await expect(confirm).toHaveCount(0)
    expect(redis.keys["session:1"].ttl).toBe(3600)

    // Opened again, the dialog counts again: a count is true for its moment.
    await rail(page).getByRole("button", { name: "More key actions" }).click()
    await page.getByRole("menuitem", { name: "Bulk actions…" }).click()
    await dialog.getByLabel("Pattern").fill("session:*")
    await dialog.getByRole("radio", { name: "Remove expiries" }).click()
    await dialog.getByRole("button", { name: "Count", exact: true }).click()
    await dialog.getByRole("button", { name: "Remove the expiry of 2 keys…" }).click()
    await confirm.getByRole("button", { name: "Remove the expiry of 2 keys" }).click()
    await expect(page.getByText("2 keys no longer set to expire")).toBeVisible()
    expect(redis.asked("/keys/bulk").at(-1)?.body).toEqual({
      pattern: "session:*",
      action: "persist",
    })
    expect(redis.keys["session:1"].ttl).toBe(-1)
  })

  test("an edit on a later page of a large key leaves the reader where they were", async ({
    page,
  }) => {
    const redis = await mockRedis(page, {
      keys: {
        big: {
          type: "hash",
          rows: Array.from({ length: 450 }, (_, i) => ({ field: `f${i}`, value: `v${i}` })),
        },
      },
    })
    await page.goto(`${KEYS}?key=big`)
    const count = pane(page).locator("[data-slot=redis-member-count]")
    await expect(count).toHaveText("200 of 450 fields")
    await pane(page).getByRole("button", { name: "Load more" }).click()
    await expect(count).toHaveText("400 of 450 fields")

    // A row of the second page, edited where it stands.
    const scroller = pane(page).getByRole("table").locator("xpath=..")
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await pane(page).getByRole("button", { name: "Edit the value of f399" }).click()
    const value = pane(page).getByRole("textbox", { name: "the value of f399" })
    await value.fill("changed")
    // Scrolling this row out of the virtual window must neither commit the
    // change nor lose it. Returning to the row should not pull focus back.
    await scroller.evaluate((el) => {
      el.scrollTop = 0
    })
    await expect(value).toHaveCount(0)
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await expect(value).toHaveValue("changed")
    await expect(value).not.toBeFocused()
    expect(redis.asked("/keys/value")).toHaveLength(0)
    await value.press("Enter")
    await expect(pane(page).getByRole("button", { name: "Edit the value of f399" })).toHaveText(
      "changed",
    )
    // The key's facts are read again; its rows are not thrown back to the first page.
    await expect.poll(() => redis.asked("/keys/meta").length).toBeGreaterThan(1)
    await expect(count).toHaveText("400 of 450 fields")
    expect(redis.asked("/keys/members").length).toBe(2)
    expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(1000)
    // The keyboard is on the value that was edited, not on nothing.
    await expect(pane(page).getByRole("button", { name: "Edit the value of f399" })).toBeFocused()

    // Refresh is the reader asking for the rows again, and gets them.
    await pane(page).getByRole("button", { name: "Refresh", exact: true }).click()
    await expect(count).toHaveText("200 of 450 fields")
  })

  test("a pattern spelled through an input method is applied once it is chosen, and its keys are the input method's", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "composition is driven through Chromium's DevTools")
    await mockRedis(page)
    const scans: string[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      // The flat list and the tree both scan by the pattern.
      if (/^\/api\/v1\/databases\/4\/keys(?:\/tree)?$/.test(url.pathname)) {
        scans.push(url.searchParams.get("pattern") ?? "")
      }
    })
    await page.goto(KEYS)
    await expect(rail(page).getByRole("button", { name: /^user/ })).toBeVisible()
    const box = rail(page).getByLabel("Key pattern")
    await box.click()
    const before = scans.length
    const ime = await page.context().newCDPSession(page)

    // Mid-word, with the candidates open: a pause longer than the box's does
    // not scan for what has not been chosen, and the Enter and Escape that
    // pick and dismiss a candidate neither apply it nor empty the box.
    await ime.send("Input.imeSetComposition", { text: "sess", selectionStart: 4, selectionEnd: 4 })
    await expect(box).toHaveValue("sess")
    // Fixed wait for a non-event: a pause past the box's own delay scans nothing mid-word.
    await page.waitForTimeout(900)
    await page.keyboard.press("Enter")
    await page.keyboard.press("Escape")
    await expect(box).toHaveValue("sess")
    expect(scans.slice(before)).not.toContain("sess")
    await expect(page).not.toHaveURL(/pattern=/)

    // Chosen, the word is the draft and the pause starts from then.
    await ime.send("Input.insertText", { text: "session:*" })
    await expect(box).toHaveValue("session:*")
    await expect(page).toHaveURL(/pattern=session%3A\*/)
    await expect.poll(() => scans.slice(before)).toContain("session:*")
    expect(scans.slice(before)).not.toContain("sess")
    await ime.detach()
  })

  test("the tree opens to the key in the address, and a pattern that is one namespace opens it", async ({
    page,
  }) => {
    await mockRedis(page)
    await page.goto(`${KEYS}?key=user%3A1%3Aprofile`)
    // A pasted link: the rail shows where the key lives, marked as the open one.
    const row = rail(page).getByRole("button", { name: "Open user:1:profile" })
    await expect(row).toBeVisible()
    await expect(row).toHaveAttribute("aria-current", "true")
    await expect(rail(page).getByRole("button", { name: /^user/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    )

    // Arriving on one namespace's keys — from the memory analysis, from a
    // namespace of the pane — the tree is not one folded row.
    await page.goto(`${KEYS}?pattern=session%3A*`)
    await expect(rail(page).getByRole("button", { name: "Open session:1" })).toBeVisible()
    // The reader may fold it again, and it stays folded.
    await rail(page)
      .getByRole("button", { name: /^session/ })
      .click()
    await expect(rail(page).getByRole("button", { name: "Open session:1" })).toHaveCount(0)
  })

  test("the tree is one tab stop, and a namespace's keys are listed from the keyboard", async ({
    page,
  }) => {
    await mockRedis(page)
    await page.goto(KEYS)
    const user = rail(page).getByRole("button", { name: /^user/ })
    await expect(user).toBeVisible()

    // From the last type chip, Tab enters the tree once and leaves it once:
    // the control beside each namespace is the pointer's, not a stop of its own.
    await rail(page)
      .getByRole("button", { name: /^Stream/ })
      .focus()
    await page.keyboard.press("Tab")
    const inTree = () =>
      page.evaluate(() =>
        Boolean(document.activeElement?.closest("[aria-label='Keys by namespace']")),
      )
    expect(await inTree()).toBe(true)
    await page.keyboard.press("Tab")
    expect(await inTree()).toBe(false)

    // The row itself has the verb: Shift+Enter lists the namespace's keys.
    await user.focus()
    await page.keyboard.press("Shift+Enter")
    await expect(page).toHaveURL(/pattern=user%3A\*/)
    await expect(rail(page).getByRole("button", { name: "Open user:2:profile" })).toBeVisible()
  })

  test("the keyboard goes back to what opened a dialog when the dialog closes", async ({
    page,
  }) => {
    await mockRedis(page)
    await page.goto(`${KEYS}?key=queue`)

    const rename = pane(page).getByRole("button", { name: "Rename", exact: true })
    await rename.focus()
    await page.keyboard.press("Enter")
    await expect(page.getByRole("dialog")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(rename).toBeFocused()

    const remove = pane(page).getByRole("button", { name: "Delete key" })
    await remove.focus()
    await page.keyboard.press("Enter")
    await expect(page.getByRole("dialog")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(remove).toBeFocused()

    // An inline edit put away with Escape leaves the keyboard on its value.
    await pane(page).getByRole("button", { name: "Edit element 1" }).first().click()
    await pane(page).getByRole("textbox", { name: "element 1" }).press("Escape")
    await expect(pane(page).getByRole("button", { name: "Edit element 1" }).first()).toBeFocused()
  })

  test("adding a member a set already has says so, and the empty member is named", async ({
    page,
  }) => {
    const redis = await mockRedis(page, {
      keys: { tags: { type: "set", rows: [{ value: "a" }, { value: "b" }, { value: "" }] } },
    })
    await page.goto(`${KEYS}?key=tags`)
    await pane(page).getByRole("button", { name: "Add member" }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByLabel("Member").fill("a")
    await dialog.getByRole("button", { name: "Add member" }).click()
    // It used to close as if it had been added.
    await expect(dialog.getByRole("alert")).toHaveText("a is already in the set.")
    expect(redis.asked("/keys/value")).toEqual([])
    await dialog.getByRole("button", { name: "Cancel" }).click()

    await expect(pane(page).getByRole("button", { name: "Remove the empty member" })).toHaveCount(1)
    await expect(pane(page).getByRole("button", { name: "Remove", exact: true })).toHaveCount(0)
  })

  test("with no key open the pane says what the database is made of, and each part is a way in", async ({
    page,
  }) => {
    const redis = await mockRedis(page)
    await page.goto(KEYS)
    const made = page.locator("[data-slot=redis-keyspace]")
    await expect(made.getByRole("heading", { name: "db0" })).toBeVisible()
    await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
    // The mix of types, in the legend's hues, from the walk the tree already made.
    await expect(made.getByRole("img", { name: /String 3, Hash 2/ })).toBeVisible()
    expect(redis.asked("/keys/tree").filter((call) => !call.query.has("prefix")).length).toBe(1)

    // A type narrows the rail to that type; pressed again, it clears.
    await made.getByRole("button", { name: /^Show only hash keys/ }).click()
    await expect(page).toHaveURL(/type=hash/)
    await expect(rail(page).getByRole("button", { name: /^Hash/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await made.getByRole("button", { name: /^Show only hash keys/ }).click()
    await expect.poll(() => where(page)).not.toContain("type=")

    // A namespace lists its keys.
    await made.getByRole("button", { name: "List the keys of user" }).click()
    await expect(page).toHaveURL(/pattern=user%3A\*/)
    await expect(rail(page).getByRole("button", { name: /^user/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    )

    // Another database of the server is one press away.
    await made.getByRole("button", { name: "Open db7" }).click()
    await expect(page).toHaveURL(/[?&]db=7(&|$)/)
  })

  test("a field's own expiry is set and removed through the field's own routes", async ({
    page,
  }) => {
    const redis = await mockRedis(page, {
      features: { hashFieldTtl: true },
      keys: {
        "user:1": {
          type: "hash",
          rows: [
            { field: "two words", value: "v" },
            { field: "token", value: "t", ttl: 120 },
          ],
        },
      },
    })
    await page.goto(`${KEYS}?key=user%3A1`)
    await expect(pane(page).getByRole("button", { name: /^Expiry of token: 2m/ })).toBeVisible()

    await pane(page).getByRole("button", { name: "Expiry of two words: —. Change it" }).click()
    const editor = page.locator("[data-slot=popover-content]")
    await editor.getByLabel("Time to live").fill("10m")
    await editor.getByRole("button", { name: "Set expiry" }).click()
    // The field's own route, which refuses a moment that has passed, and no
    // console line.
    await expect
      .poll(() => redis.asked("/keys/field/expire").at(-1)?.body)
      .toEqual({ key: "user:1", field: "two words", ttl: 600 })
    expect(redis.asked("/redis/command")).toHaveLength(0)
    await expect(
      pane(page).getByRole("button", { name: /^Expiry of two words: 10m/ }),
    ).toBeVisible()

    await pane(page)
      .getByRole("button", { name: /^Expiry of token: / })
      .click()
    await editor.getByRole("button", { name: "Remove expiry" }).click()
    await expect
      .poll(() => redis.asked("/keys/field/persist").at(-1)?.body)
      .toEqual({ key: "user:1", field: "token" })
    await expect(
      pane(page).getByRole("button", { name: "Expiry of token: —. Change it" }),
    ).toBeVisible()
  })

  test("a stream is trimmed before an entry, and a pending entry is handed to another consumer", async ({
    page,
  }) => {
    const redis = await mockRedis(page, {
      keys: {
        "stream:orders": {
          ...DEFAULT_KEYS["stream:orders"],
          groups: [
            {
              name: "workers",
              lastDeliveredId: "1790882554510-1",
              pending: 1,
              consumers: [
                { name: "alice", pending: 1, idleMs: 60_000 },
                { name: "bob", pending: 0, idleMs: 1000 },
              ],
            },
          ],
          pending: [{ id: "1790882554510-0", consumer: "alice", idleMs: 60_000, deliveries: 3 }],
        },
      },
    })
    await page.goto(`${KEYS}?key=stream%3Aorders`)

    await pane(page).getByRole("button", { name: "Trim…" }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByRole("radio", { name: "Before an entry" }).click()
    await dialog.getByLabel("Entry id").fill("not an id")
    await expect(dialog.getByRole("button", { name: "Remove the older entries" })).toBeDisabled()
    await dialog.getByLabel("Entry id").fill("1790882554510-1")
    await dialog.getByRole("button", { name: "Remove the older entries" }).click()
    await expect
      .poll(() => redis.asked("/keys/stream/trim").at(-1)?.body)
      .toEqual({ key: "stream:orders", minId: "1790882554510-1" })

    await pane(page)
      .getByRole("button", { name: /^Consumer groups/ })
      .click()
    await pane(page).getByText("Pending entries").click()
    await pane(page).getByRole("button", { name: "Claim…" }).click()
    await expect(dialog).toContainText("Held by")
    // The holder is not offered as the one to hand it to.
    await expect(dialog.getByRole("button", { name: "alice" })).toHaveCount(0)
    await dialog.getByRole("button", { name: "bob" }).click()
    await dialog.getByRole("button", { name: "Claim entry" }).click()
    await expect
      .poll(() => redis.asked("/keys/stream/claim").at(-1)?.body)
      .toEqual({
        key: "stream:orders",
        group: "workers",
        consumer: "bob",
        ids: ["1790882554510-0"],
      })
  })

  test("what a group left pending long enough is claimed in one press, where the server can", async ({
    page,
  }) => {
    const redis = await mockRedis(page, { features: { streamAutoClaim: true }, keys: PENDING })
    await openPending(page)
    await pane(page).getByRole("button", { name: "Claim idle entries…" }).click()
    const dialog = page.getByRole("dialog", { name: "Claim idle entries" })
    await expect(dialog.getByRole("button", { name: "Claim entries" })).toBeDisabled()
    await dialog.getByRole("button", { name: "bob" }).click()
    await dialog.getByLabel("Pending for at least").fill("5")
    await dialog.getByRole("button", { name: "Claim entries" }).click()
    await expect
      .poll(() => redis.asked("/keys/stream/claim").at(-1)?.body)
      .toEqual({
        key: "stream:orders",
        group: "workers",
        consumer: "bob",
        auto: true,
        minIdleMs: 300_000,
        count: 100,
      })
    await expect(dialog.getByRole("status")).toContainText(
      "1 entry handed to bob. Nothing else has been pending that long.",
    )
    // Nothing goes through the console's route any more.
    expect(redis.asked("/redis/command")).toHaveLength(0)
  })

  test("a claim the server refuses is said in the dialog, which stays open", async ({ page }) => {
    await mockRedis(page, {
      features: { streamAutoClaim: true },
      keys: PENDING,
      failing: /^\/keys\/stream\/claim$/,
    })
    await openPending(page)
    await pane(page).getByRole("button", { name: "Claim idle entries…" }).click()
    const dialog = page.getByRole("dialog", { name: "Claim idle entries" })
    await dialog.getByLabel("Hand them to").fill("carol")
    await dialog.getByRole("button", { name: "Claim entries" }).click()
    await expect(dialog.getByRole("alert")).toContainText("the server did not answer")
    await expect(dialog.getByRole("button", { name: "Claim entries" })).toBeEnabled()
  })

  test("without XAUTOCLAIM there is no claim of idle entries, and a reader claims nothing", async ({
    page,
  }) => {
    await mockRedis(page, { keys: PENDING })
    await openPending(page)
    await expect(pane(page).getByRole("button", { name: "Claim…" })).toBeVisible()
    await expect(pane(page).getByRole("button", { name: "Claim idle entries…" })).toHaveCount(0)

    await mockRedis(page, { viewer: true, features: { streamAutoClaim: true }, keys: PENDING })
    await openPending(page)
    await expect(pane(page).getByText("1790882554510-0")).toBeVisible()
    await expect(pane(page).getByRole("button", { name: "Claim…" })).toHaveCount(0)
    await expect(pane(page).getByRole("button", { name: "Claim idle entries…" })).toHaveCount(0)
  })

  test("at a phone's width the claim of idle entries scrolls nowhere sideways", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockRedis(page, { features: { streamAutoClaim: true }, keys: PENDING })
    await openPending(page)
    await pane(page).getByRole("button", { name: "Claim idle entries…" }).click()
    const dialog = page.getByRole("dialog", { name: "Claim idle entries" })
    await expect(dialog).toBeVisible()
    const sideways = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll("[role=dialog]")].some(
        (el) => el.scrollWidth > el.clientWidth + 1,
      ),
    )
    expect(sideways, "the dialog scrolls sideways").toBe(false)
  })

  test("how long a key had been idle is read once, and never from the page's own reads", async ({
    page,
  }) => {
    // The server's clock is reset by the read that opens the key: the second
    // answer, and every one after it, is the time since this page looked.
    await mockRedis(page, { idleClock: true })
    // A pasted link to a key nothing has read for 38 minutes.
    await page.goto(`${KEYS}?key=user%3A2%3Aprofile`)
    // The fact is said inline, "Idle when opened 38m 3s": its label and value
    // are one FormFact.
    const idle = pane(page).getByText("idle when opened", { exact: true }).locator("..")
    await expect(idle).toContainText("38m")
    await pane(page).getByRole("button", { name: "Refresh", exact: true }).click()
    await expect(pane(page).getByRole("heading", { name: "user:2:profile" })).toBeVisible()
    await expect(idle).toContainText("38m")

    // A key the list has just drawn was read by the list: its idle time is
    // that moment, and is said to be the page's own instead of being printed.
    await rail(page).getByRole("button", { name: "Open leaderboard" }).click()
    await expect(pane(page).getByRole("heading", { name: "leaderboard" })).toBeVisible()
    await pane(page).getByRole("button", { name: "Why idle when opened is not known" }).hover()
    await expect(page.getByRole("tooltip")).toContainText("a read resets the server's idle clock")
  })

  test("on a phone a key's rows are drawn down instead of across, with their controls on screen", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    })
    const page = await context.newPage()
    await mockRedis(page)
    for (const key of ["user:1:profile", "queue", "leaderboard", "stream:orders"]) {
      await page.goto(`${KEYS}?key=${encodeURIComponent(key)}`)
      const table = pane(page).getByRole("table")
      await expect(table).toHaveAttribute("data-shape", "stacked")
      // Nothing to drag sideways for: the table is as wide as its pane.
      const fits = await table
        .locator("xpath=..")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      expect(fits, `${key} scrolls sideways`).toBe(true)
      // Every control of the first row is inside the window.
      const edges = await table
        .getByRole("row")
        .first()
        .getByRole("button")
        .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().right))
      expect(edges.length, `${key} has row controls`).toBeGreaterThan(0)
      for (const edge of edges) expect(edge).toBeLessThanOrEqual(390)
    }
    // A stream's entry shows what it holds, which a sideways table hid.
    await expect(pane(page).getByRole("row").first()).toContainText("order=1")
    await context.close()
  })
})

test.describe("console", () => {
  const prompt = (page: Page) => page.getByRole("combobox", { name: "Command" })
  const log = (page: Page) => page.locator("[data-slot=redis-transcript]")
  const VERDICTS = {
    DEL: {
      class: "dangerous",
      reasons: ["deletes keys"],
      requires: ["service.control", "destructive"],
    },
    SET: { class: "write" },
    SUBSCRIBE: {
      class: "blocked",
      allowed: false,
      reasons: ["turns the connection into a subscription; use the Pub/Sub page"],
    },
  }

  test("the server's verdict decides: a read runs, a removal is confirmed first, a blocked command is refused", async ({
    page,
  }) => {
    const redis = await mockRedis(page, { verdicts: VERDICTS, db: 3 })
    await page.goto(CONSOLE)

    await prompt(page).fill("GET session:2")
    await prompt(page).press("Enter")
    await expect(log(page)).toContainText('"plain"')
    // The command runs in the database on screen, which nothing has named yet.
    expect(redis.asked("/redis/command").at(-1)?.body).toEqual({ command: "GET session:2" })

    await prompt(page).fill("SUBSCRIBE news")
    await prompt(page).press("Enter")
    await expect(log(page)).toContainText(
      "Not run: SUBSCRIBE turns the connection into a subscription",
    )
    expect(redis.asked("/redis/command").length).toBe(1)

    await prompt(page).fill("DEL session:2")
    await prompt(page).press("Enter")
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("DEL session:2")
    await expect(dialog).toContainText("DEL deletes keys")
    // Nothing has been sent while the question stands.
    expect(redis.asked("/redis/command").length).toBe(1)
    await dialog.getByRole("button", { name: "Cancel" }).click()
    expect(redis.keys["session:2"]).toBeDefined()

    await prompt(page).fill("DEL session:2")
    await prompt(page).press("Enter")
    await page.getByRole("dialog").getByRole("button", { name: "Run command" }).click()
    await expect(log(page)).toContainText("(integer) 1")
    expect(redis.keys["session:2"]).toBeUndefined()
  })

  test("a role without the capability a command wants is told which, and nothing is sent", async ({
    page,
  }) => {
    const redis = await mockRedis(page, {
      limited: true,
      verdicts: { DEL: { ...VERDICTS.DEL, allowed: false } },
    })
    await page.goto(CONSOLE)
    await prompt(page).fill("DEL session:2")
    await prompt(page).press("Enter")
    await expect(log(page)).toContainText("needs service control and the destructive capability")
    expect(redis.asked("/redis/command")).toEqual([])
  })

  test("a protected connection runs what reads and refuses the rest before sending it", async ({
    page,
  }) => {
    const redis = await mockRedis(page, { verdicts: VERDICTS, rows: { 4: { readOnly: true } } })
    await page.goto(CONSOLE)
    await prompt(page).fill("GET session:2")
    await prompt(page).press("Enter")
    await expect(log(page)).toContainText('"plain"')
    await prompt(page).fill("SET session:2 x")
    await prompt(page).press("Enter")
    await expect(log(page)).toContainText("Not run: this connection is protected")
    expect(redis.asked("/redis/command").length).toBe(1)
  })

  test("a reader has no prompt, and still has the reference", async ({ page }) => {
    await mockRedis(page, { viewer: true })
    await page.goto(CONSOLE)
    await expect(page.getByText("Your role cannot run commands")).toBeVisible()
    await expect(prompt(page)).toHaveCount(0)
    await expect(page.locator("[data-slot=redis-command-helper]")).toContainText("string")
  })

  test("Tab completes a command from the server's reference, the syntax is shown, and Up walks the history", async ({
    page,
  }) => {
    await mockRedis(page)
    await page.goto(CONSOLE)

    await prompt(page).pressSequentially("hg")
    await expect(page.getByRole("option", { name: /HGETALL/ })).toBeVisible()
    await prompt(page).press("Tab")
    await expect(prompt(page)).toHaveValue("HGETALL ")
    await expect(page.locator("[data-slot=redis-syntax]")).toContainText("HGETALL key")
    await prompt(page).pressSequentially("user:1:profile")
    await prompt(page).press("Enter")
    await expect(log(page)).toContainText("HGETALL user:1:profile")

    await expect(prompt(page)).toHaveValue("")
    await prompt(page).press("ArrowUp")
    await expect(prompt(page)).toHaveValue("HGETALL user:1:profile")
    await prompt(page).press("ArrowDown")
    await expect(prompt(page)).toHaveValue("")

    // The reference pane puts a command in the prompt.
    const helper = page.locator("[data-slot=redis-command-helper]")
    await helper.getByRole("textbox", { name: "Find a command" }).fill("deletes")
    await helper.getByRole("button", { name: /^DEL/ }).click()
    await expect(helper).toContainText("Deletes one or more keys.")
    await helper.getByRole("button", { name: "Put it in the prompt" }).click()
    await expect(prompt(page)).toHaveValue("DEL ")
  })

  test("a server that does not describe its commands still lists them", async ({ page }) => {
    await mockRedis(page, { documented: false })
    await page.goto(CONSOLE)
    const helper = page.locator("[data-slot=redis-command-helper]")
    await expect(helper).toContainText("lists its commands without describing them")
    await helper.getByRole("button", { name: /^string/ }).click()
    await expect(helper.getByRole("button", { name: /^GETDEL/ })).toBeVisible()
  })

  test("the live feeds are an administrator's; the channel list and publishing are not", async ({
    page,
  }) => {
    await mockRedis(page, { limited: true })
    await page.goto(CONSOLE)
    await openPageViews(page)
    await expect(page.getByRole("tab", { name: "Monitor", exact: true })).toHaveCount(0)
    await choosePageView(page, "Pub/Sub", true)
    await expect(page).toHaveURL(/view=pubsub/)
    await expect(page.getByText("orders.created")).toBeVisible()
    await expect(page.getByRole("button", { name: "Publish", exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Listen" })).toHaveCount(0)
    await expect(page.getByText("shown to administrators only")).toBeVisible()
  })

  test("the monitor records over its socket, ends on its own and does not start again", async ({
    page,
  }) => {
    let opened = 0
    await mockRedis(page)
    await page.routeWebSocket("**/api/v1/databases/4/redis/monitor**", (socket) => {
      opened += 1
      const send = (type: string, data: unknown) =>
        socket.send(JSON.stringify({ type, data, ts: Date.now() }))
      send("meta", { seconds: 10, max: 5000, flavor: "redis", version: "7.4.1" })
      send("commands", [
        { at: 1_790_882_554.5, db: 0, client: "10.0.0.5:51000", command: "SET", args: ["k", "v"] },
        { at: 1_790_882_554.6, db: 0, client: "10.0.0.5:51000", command: "GET", args: ["k"] },
      ])
      send("end", { reason: "duration", count: 2, dropped: 0 })
      void socket.close({ code: 1000 })
    })
    await page.goto(`${CONSOLE}?view=monitor`)

    // Nothing is recorded until it is asked for, and the cost is said first.
    await expect(page.getByText("A run shows every client's commands")).toBeVisible()
    expect(opened).toBe(0)
    await page.getByRole("radio", { name: "10 s" }).click()
    await page.getByRole("button", { name: "Start recording" }).click()

    await expect(page.getByRole("log", { name: "Commands the server ran" })).toContainText("SET")
    await expect(page.getByText("The run reached its time")).toBeVisible()
    await expect(page.getByText("2 commands")).toBeVisible()
    // The socket hook reconnects a socket that drops; a run that ended is not one.
    // Fixed wait for a non-event: a run that ended does not reconnect.
    await page.waitForTimeout(2500)
    expect(opened).toBe(1)
  })

  test("MONITOR typed at the prompt is refused with the view that does it", async ({ page }) => {
    await mockRedis(page, {
      verdicts: {
        MONITOR: {
          class: "blocked",
          allowed: false,
          // The server's sentence names a page this product does not have.
          reasons: [
            "streams every command the server runs; use the Profiler, which is built for it",
          ],
        },
      },
    })
    await page.goto(CONSOLE)
    await prompt(page).fill("MONITOR")
    await prompt(page).press("Enter")
    await expect(log(page)).toContainText("The Monitor view is built for it.")
    await expect(log(page)).not.toContainText("Profiler")
    await log(page).getByRole("button", { name: "Open Monitor" }).click()
    await expect(page).toHaveURL(/view=monitor/)
    await expect(page.getByRole("button", { name: "Start recording" })).toBeVisible()
  })

  for (const [view, path, action] of [
    ["monitor", "monitor", "Start recording"],
    ["pubsub", "subscribe", "Listen"],
  ]) {
    test(`stopping ${view} while it opens is distinct from a refused feed`, async ({ page }) => {
      await mockRedis(page)
      let attempts = 0
      await page.routeWebSocket(`**/api/v1/databases/4/redis/${path}**`, (socket) => {
        attempts++
        if (attempts === 2) return socket.close()
      })
      await page.goto(`${CONSOLE}?view=${view}`)
      const start = page.getByRole("button", { name: action, exact: true })
      const refused = page.getByText(/The feed could not be opened/)
      await start.click()
      await expect.poll(() => attempts).toBe(1)
      await page.getByRole("button", { name: "Stop", exact: true }).click()
      await expect(start).toBeVisible()
      expect(attempts).toBe(1)
      await expect(refused).toHaveCount(0)
      await start.click()
      await expect(refused).toBeVisible()
      await expect(start).toBeVisible()
      expect(attempts).toBe(2)
    })
  }

  test("what was heard on Pub/Sub is still there after looking at another view", async ({
    page,
  }) => {
    await mockRedis(page)
    await page.routeWebSocket("**/api/v1/databases/4/redis/subscribe**", (socket) => {
      const send = (type: string, data: unknown) =>
        socket.send(JSON.stringify({ type, data, ts: Date.now() }))
      send("meta", { seconds: 300, max: 5000, channels: [], patterns: ["*"] })
      send("messages", [{ channel: "orders.created", pattern: "*", payload: "order 41", bytes: 8 }])
    })
    await page.goto(`${CONSOLE}?view=pubsub`)
    await page.getByRole("button", { name: "Listen", exact: true }).click()
    await expect(page.getByRole("log", { name: "Published messages" })).toContainText("order 41")

    await choosePageView(page, "Console", true)
    await expect(prompt(page)).toBeVisible()
    await expect.poll(() => where(page)).not.toContain("view=")
    await choosePageView(page, "Pub/Sub", true)
    // The messages are where they were; the feed is not kept open behind
    // another view, and says so.
    await expect(page.getByRole("log", { name: "Published messages" })).toContainText("order 41")
    await expect(page.getByText("Stopped when you left this view")).toBeVisible()
    await expect(page.getByRole("button", { name: "Listen again" })).toBeVisible()
  })
})

test.describe("touch channel list", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
  test("choosing a channel fills the publish field without submitting", async ({ page }) => {
    await mockRedis(page)
    await page.goto(`${CONSOLE}?view=pubsub`)
    const channel = page.getByTitle("Publish to orders.created")
    await expectPressBox(channel)
    await channel.tap({ position: { x: 10, y: 40 } })
    await expect(page.getByLabel("Publish to", { exact: true })).toHaveValue("orders.created")
  })
})

test.describe("performance", () => {
  test("performance keeps its charts and derives rates without metric cards", async ({ page }) => {
    await mockRedis(page)
    await page.goto(PERFORMANCE)

    await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
    const throughput = page.locator("[data-slot=panel]").filter({
      has: page.getByRole("heading", { name: "Throughput", exact: true }),
    })
    await expect(throughput.getByRole("row", { name: /^Commands/ })).toContainText(
      /[1-9][\d.]*\/s/,
      { timeout: 15_000 },
    )
    await expect(page.getByRole("heading", { name: "Throughput" })).toBeVisible()
    await expect(page.getByText("since this page was opened")).toBeVisible()
    // The keyspace, database by database.
    await expect(page.getByRole("row").filter({ hasText: "db7" })).toContainText("41")
  })

  test("performance opens on the recorder's last hour, each chart headed by its reading", async ({
    page,
  }) => {
    await mockRedis(page)
    const opened = Date.now()
    const at = (index: number) => opened - 90_000 + index * 30_000
    // Registered over the fixture's, so it answers first.
    await page.route("**/api/v1/databases/4/stats/history**", (route) =>
      route.fulfill({
        json: {
          everySeconds: 30,
          retentionHours: 168,
          samples: [0, 1, 2].map((index) => ({
            at: at(index),
            gap: false,
            stats: {
              server: {
                sampledAtMs: at(index),
                counters: {
                  total_commands_processed: index * 30_000,
                  keyspace_hits: index * 2_700,
                  keyspace_misses: index * 300,
                  used_memory: 8_000_000,
                  connected_clients: 3,
                },
              },
            },
          })),
        },
      }),
    )
    // The page's own clock stands still: whatever rate is read is the recorder's.
    await page.clock.install({ time: new Date(opened) })
    await page.clock.pauseAt(new Date(opened + 1_000))
    await page.goto(PERFORMANCE)

    await expect(page.getByText("The last hour as the recorder kept it")).toBeVisible()
    await expect(page.getByText("Commands, newest reading: 1,000/s commands")).toBeAttached()
    await expect(page.getByText("Hits, newest reading: 90.0% hit")).toBeAttached()
    await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  })

  test("memory is analysed when asked, and says how much was measured", async ({ page }) => {
    const redis = await mockRedis(page)
    await page.goto(`${PERFORMANCE}?view=memory`)
    await expect(page.getByText("has not been analysed")).toBeVisible()
    expect(redis.asked("/redis/analysis")).toEqual([])

    await page.getByRole("button", { name: "Analyse memory" }).click()
    const report = page.locator("[data-slot=redis-analysis]")
    await expect(report).toContainText("10,000 of 2,000 keys")
    await expect(report).toContainText("scaled ×2.00 to the database")
    await expect(report.getByRole("img", { name: /Hash .* String/ })).toBeVisible()
    expect(redis.asked("/redis/analysis").at(-1)?.query.get("sample")).toBe("10000")

    // A namespace opens the keys under it; the report is still there on the way back.
    await report.getByRole("button", { name: "Open the keys of user" }).click()
    await expect(page).toHaveURL(/\/databases\/4\/data\?.*pattern=user%3A\*/)
    await page.goBack()
    await expect(page.locator("[data-slot=redis-analysis]")).toContainText("10,000 of 2,000 keys")
    expect(redis.asked("/redis/analysis").length).toBe(1)
  })

  test("emptying the slow log and disconnecting a client are confirmed, and neither is offered to a role that may not remove", async ({
    page,
  }) => {
    const redis = await mockRedis(page)
    await page.goto(`${PERFORMANCE}?view=slowlog`)
    await expect(page.getByRole("row").filter({ hasText: "KEYS" })).toContainText("25 ms")
    // The server keeps the whole line, the command first: it is printed once.
    await expect(page.getByRole("row").filter({ hasText: "KEYS" }).locator("td").nth(2)).toHaveText(
      "KEYS *",
    )
    await page.getByRole("button", { name: "Empty the log" }).click()
    await expect(page.getByRole("dialog")).toContainText("cache")
    expect(redis.asked("/redis/slowlog/reset")).toEqual([])
    await page.getByRole("dialog").getByRole("button", { name: "Empty the slow log" }).click()
    await expect.poll(() => redis.asked("/redis/slowlog/reset").length).toBe(1)

    await choosePageView(page, /^Clients/)
    await expect(page).toHaveURL(/view=clients/)
    // The connection this request used is marked and cannot be cut.
    await expect(page.getByRole("row").filter({ hasText: "this dashboard" })).toBeVisible()
    await expect(page.getByRole("button", { name: /^Disconnect / })).toHaveCount(1)
    await page.getByRole("button", { name: "Disconnect worker" }).click()
    await page.getByRole("dialog").getByRole("button", { name: "Disconnect", exact: true }).click()
    await expect.poll(() => redis.asked("/redis/clients/kill").at(-1)?.body).toEqual({ id: 7 })
  })

  test("a role that may not remove is offered neither", async ({ page }) => {
    await mockRedis(page, { limited: true })
    await page.goto(`${PERFORMANCE}?view=slowlog`)
    await expect(page.getByRole("row").filter({ hasText: "KEYS" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Empty the log" })).toHaveCount(0)
    await choosePageView(page, /^Clients/)
    await expect(page.getByRole("row").filter({ hasText: "worker" })).toBeVisible()
    await expect(page.getByRole("button", { name: /^Disconnect / })).toHaveCount(0)
  })

  test("commands are ranked by the time they cost, and a save is asked of the server", async ({
    page,
  }) => {
    const redis = await mockRedis(page)
    await page.goto(`${PERFORMANCE}?view=commands`)
    const names = () =>
      page
        .getByRole("row")
        .locator("td:first-child > span:first-child")
        .evaluateAll((cells) => cells.map((cell) => cell.textContent))
    await expect.poll(names).toEqual(["SET", "GET", "KEYS"])
    await page.getByRole("button", { name: "Time per call" }).click()
    await expect.poll(names).toEqual(["KEYS", "SET", "GET"])

    await choosePageView(page, "Persistence & replication")
    await expect(page.getByText("after 1h if 1 key changed")).toBeVisible()
    await page.getByRole("button", { name: "Save now" }).click()
    await expect.poll(() => redis.asked("/redis/save").at(-1)?.body).toEqual({ mode: "bgsave" })
    await expect(page.getByRole("button", { name: "Rewrite now" })).toBeVisible()
  })

  test("a flavour without a feature draws no control for it", async ({ page }) => {
    await mockRedis(page, {
      summaries: {
        4: {
          flavor: "dragonfly",
          flavorLabel: "Dragonfly",
          versionNumber: "2.0.0",
          capabilities: { aofRewrite: false },
        },
      },
    })
    await page.goto(`${PERFORMANCE}?view=persistence`)
    await expect(page.getByRole("button", { name: "Save now" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Rewrite now" })).toHaveCount(0)
  })

  test("a server that answers nothing is an error with a way to try again", async ({ page }) => {
    const redis = await mockRedis(page, { failing: /^\/stats$/ })
    await page.goto(PERFORMANCE)
    // The framework keeps an empty alert of its own, for route changes.
    const failure = page.getByRole("alert").filter({ hasText: "the server did not answer" })
    await expect(failure).toBeVisible()
    redis.heal()
    await page.getByRole("button", { name: "Try again" }).click()
    await expect(failure).toHaveCount(0)
    await expect(page.getByText("Connected, newest reading: 3 connected")).toBeAttached()
    await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  })
})

/** Every visible button with no text of its own and no name from anywhere else. */
function unnamedControls(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>("button, [role='button']")) {
      if (el.offsetParent === null && el.getAttribute("aria-hidden") !== "true") continue
      const text = (el.textContent ?? "").trim()
      if (text.length > 0) continue
      const named =
        el.getAttribute("aria-label") ||
        el.getAttribute("aria-labelledby") ||
        el.querySelector(".sr-only")
      if (!named) bad.push(el.outerHTML.slice(0, 160))
    }
    return bad
  })
}

/** Fully rounded, filled labels. */
function filledPills(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>("span, div")) {
      if (el.dataset.slot === "user-avatar") continue
      const s = getComputedStyle(el)
      const r = parseFloat(s.borderTopLeftRadius)
      const h = el.getBoundingClientRect().height
      if (!h || h > 32 || r < h / 2) continue
      const filled = s.backgroundColor !== "rgba(0, 0, 0, 0)" && s.backgroundColor !== "transparent"
      const text = (el.textContent ?? "").trim()
      if (filled && text.length > 0) bad.push(el.outerHTML.slice(0, 140))
    }
    return bad
  })
}

/** Text a centred row sets off its own centre line. */
function offCentreText(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = []
    for (const item of document.querySelectorAll<HTMLElement>("body *")) {
      const row = item.parentElement
      if (!row) continue
      const rowStyle = getComputedStyle(row)
      if (!rowStyle.display.endsWith("flex") || !rowStyle.flexDirection.startsWith("row")) continue
      const style = getComputedStyle(item)
      const align = ["auto", "normal"].includes(style.alignSelf)
        ? rowStyle.alignItems
        : style.alignSelf
      if (align !== "center" || style.display !== "block" || style.position === "absolute") continue
      // A glyph that turns has no centre line to be off: its ink is wherever the
      // turn has it at that instant, and under load this caught a spinner mid-turn.
      if (style.animationName !== "none" && style.animationIterationCount === "infinite") continue
      const box = item.getBoundingClientRect()
      if (box.height < 2 || box.width < 2) continue
      const blocks = [...item.children].some((child) => {
        const display = getComputedStyle(child).display
        return display !== "none" && !display.startsWith("inline")
      })
      if (blocks) continue
      const range = document.createRange()
      range.selectNodeContents(item)
      const ink = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
      if (ink.length === 0) continue
      const top = Math.min(...ink.map((r) => r.top))
      const bottom = Math.max(...ink.map((r) => r.bottom))
      const offset = (top + bottom) / 2 - (box.top + box.bottom) / 2
      if (Math.abs(offset) >= 1.5) {
        bad.push(`${offset.toFixed(1)}px ${item.outerHTML.slice(0, 140)}`)
      }
    }
    return bad
  })
}

/** The design system's structural rules, held on what is on screen now. */
async function expectTheRules(page: Page, where: string) {
  await page.waitForLoadState("networkidle")
  expect(await unnamedControls(page), `unlabelled icon-only controls on ${where}`).toEqual([])
  expect(await offCentreText(page), `text off its row's centre line on ${where}`).toEqual([])
  expect(await filledPills(page), `fully rounded filled chips on ${where}`).toEqual([])
  const registers = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-slot='page']")].map(
      (el) => el.dataset.register ?? "(unset)",
    ),
  )
  expect(registers, `${where} declares one register, and it is reading`).toEqual(["reading"])
  expect(await page.locator("[data-slot='flow-panel']").count(), `${where} has no flow panel`).toBe(
    0,
  )
  const sideways = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll("[data-slot=page]")]
      .map((el) => el.parentElement ?? el)
      .some((el) => el.scrollWidth > el.clientWidth + 1),
  )
  expect(sideways, `${where} scrolls sideways`).toBe(false)
  // The list and its compact picker control a panel within the current page.
  expect(
    await page.getByRole("navigation", { name: /views$/ }).count(),
    `${where} adds a navigation landmark for its views`,
  ).toBe(0)
}

for (const [label, viewport] of [
  ["", { width: 1280, height: 800 }],
  [" at a phone's width", { width: 390, height: 844 }],
] as const) {
  test(`the Redis pages keep the design system's rules${label}`, async ({ page }) => {
    test.setTimeout(120_000)
    await page.setViewportSize(viewport)
    await mockRedis(page, {
      features: { json: true },
      keys: {
        ...DEFAULT_KEYS,
        "doc:1": { type: "ReJSON-RL", json: '{"id":1,"tags":["a"]}' },
      },
      rows: { 4: { environment: "production" } },
    })

    // The keys, with none open and with one of each kind of editor.
    await page.goto(KEYS)
    await expect(rail(page)).toBeVisible()
    await expectTheRules(page, "the key browser")
    for (const key of [
      "session:1",
      "binary:blob",
      "user:1:profile",
      "queue",
      "user:1:roles",
      "leaderboard",
      "stream:orders",
      "doc:1",
      "expired:key",
    ]) {
      await page.goto(`${KEYS}?key=${encodeURIComponent(key)}`)
      await expect(page.locator("[data-slot=page]")).toBeVisible()
      await expectTheRules(page, `the key ${key}`)
    }

    // A dialog and a confirmation over the key browser.
    await page.goto(`${KEYS}?key=queue`)
    await pane(page).getByRole("button", { name: "Rename", exact: true }).click()
    await expect(page.getByRole("dialog")).toBeVisible()
    await expectTheRules(page, "the rename dialog")
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click()
    await pane(page).getByRole("button", { name: "Delete key" }).click()
    await expect(page.getByRole("dialog")).toBeVisible()
    await expectTheRules(page, "the delete confirmation")

    for (const path of [CONSOLE, `${CONSOLE}?view=pubsub`, `${CONSOLE}?view=monitor`]) {
      await page.goto(path)
      await expect(page.locator("[data-slot=page]")).toBeVisible()
      await expectTheRules(page, path)
    }
    for (const view of ["", "memory", "slowlog", "clients", "commands", "persistence"]) {
      await page.goto(view ? `${PERFORMANCE}?view=${view}` : PERFORMANCE)
      await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
      await expectTheRules(page, `performance ${view || "overview"}`)
    }
  })
}

test("the claim and the field expiry forms, for the record @shots", async ({ page }) => {
  test.skip(!process.env.JD_SHOTS, "JD_SHOTS names where the screenshots go")
  const shots = process.env.JD_SHOTS
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockRedis(page, {
    features: { hashFieldTtl: true, streamAutoClaim: true },
    keys: {
      ...PENDING,
      "session:index": {
        type: "hash",
        rows: [
          { field: "user:7", value: "a1f9c2e0", ttl: 1800 },
          { field: "user:12", value: "77be01d4", ttl: 240 },
          { field: "user:31", value: "c0ffee91" },
        ],
      },
    },
  })
  await page.goto(`${KEYS}?key=session%3Aindex`)
  await pane(page).getByRole("button", { name: "Expiry of user:31: —. Change it" }).click()
  await expect(page.locator("[data-slot=popover-content]")).toBeVisible()
  await page.screenshot({ path: `${shots}/field-expiry-1440.png` })
  await page.keyboard.press("Escape")

  await openPending(page)
  await pane(page).getByRole("button", { name: "Claim…" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "bob" }).click()
  await page.screenshot({ path: `${shots}/claim-entry-1440.png` })
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click()

  await pane(page).getByRole("button", { name: "Claim idle entries…" }).click()
  const dialog = page.getByRole("dialog", { name: "Claim idle entries" })
  await dialog.getByRole("button", { name: "bob" }).click()
  await dialog.getByRole("button", { name: "Claim entries" }).click()
  await expect(dialog.getByRole("status")).toBeVisible()
  await page.screenshot({ path: `${shots}/claim-idle-1440.png` })

  await page.setViewportSize({ width: 390, height: 844 })
  await openPending(page)
  await pane(page).getByRole("button", { name: "Claim idle entries…" }).click()
  await expect(page.getByRole("dialog", { name: "Claim idle entries" })).toBeVisible()
  await page.screenshot({ path: `${shots}/claim-idle-390.png` })
})

/* ------------------------------------------- the frame's head, and a phone */

test("the keys and the console stand under the frame's one head, with the glyph-only controls in its menu", async ({
  page,
}) => {
  await mockRedis(page)
  await page.goto(`${KEYS}?key=user%3A1%3Aprofile`)
  await expect(pane(page).getByRole("heading", { name: "user:1:profile" })).toBeVisible()
  await expect(page.locator("[data-slot=database-strip]")).toHaveCount(1)
  await expect(page.locator("[data-slot=redis-keys] [data-slot=database-strip]")).toHaveCount(1)
  await expect(head(page).getByRole("link", { name: "Back to cache's Home" })).toHaveAttribute(
    "href",
    "/databases/4",
  )
  await expect(head(page)).toContainText("Redis")

  // The keys are a column to put away, from the menu.
  await headMenu(page, "Hide the keys")
  await expect(rail(page)).toHaveCount(0)
  await headMenu(page, "Show the keys")
  await expect(rail(page)).toBeVisible()

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(CONSOLE)
  await expect(page.locator("[data-slot=redis-console] [data-slot=database-strip]")).toHaveCount(1)
  const toolbar = page.locator("[data-page-views=workbench] [data-slot=pane-header]").first()
  await expect(toolbar).toHaveCSS("height", "40px")
  await expect(toolbar.locator("[data-slot=page-view-picker]")).toContainText("Console")
  await expect(page.locator("[data-slot=redis-command-helper]")).toBeVisible()
  await head(page)
    .getByRole("button", { name: /^Actions for / })
    .click()
  await expect(page.getByRole("menuitem").nth(0)).toHaveText("Clear the transcript")
  await expect(page.getByRole("menuitem").nth(1)).toHaveText("Hide the commands")
  await page.getByRole("menuitem", { name: "Hide the commands" }).click()
  await expect(page.locator("[data-slot=redis-command-helper]")).toHaveCount(0)
})

test("on a phone the keys and the open key are two panes, and what the database is made of can be reached", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockRedis(page)
  await page.goto(KEYS)
  await expect(rail(page)).toBeVisible()
  await expect(paneBar(page).getByRole("button")).toHaveText(["Keys", "Keyspace"])
  const foot = (await paneBar(page).boundingBox())!
  expect(Math.round(foot.y + foot.height)).toBe(844)

  // With no key open the other pane is the keyspace: a phone could not reach it before.
  await showPane(page, "Keyspace")
  await expect(rail(page)).toHaveCount(0)
  await expect(page.locator("[data-slot=redis-keyspace]")).toBeVisible()

  // Opening a key puts the keys away, and the bar names the pane for it.
  await showPane(page, "Keys")
  await expectOnlyPane(page)
  await rail(page).getByRole("button", { name: "Open leaderboard" }).click()
  await expect(pane(page).getByRole("heading", { name: "leaderboard" })).toBeVisible()
  await expect(rail(page)).toHaveCount(0)
  await expect(paneBar(page).getByRole("button")).toHaveText(["Keys", "Key"])

  // The console and its reference are two panes too.
  await page.goto(CONSOLE)
  await expect(paneBar(page).getByRole("button")).toHaveText(["Console", "Commands"])
  await showPane(page, "Commands")
  await expect(paneBar(page).getByRole("button", { name: "Commands" })).toHaveAttribute(
    "aria-current",
    "page",
  )
})

test("the Redis workbenches, state by state @shots", async ({ page }) => {
  test.skip(!process.env.JD_SHOTS, "set JD_SHOTS to a directory to save the screenshots")
  test.setTimeout(180_000)
  const shots = process.env.JD_SHOTS!
  for (const width of [1280, 390]) {
    const phone = width === 390
    await page.setViewportSize({ width, height: phone ? 844 : 800 })
    await page.unrouteAll({ behavior: "ignoreErrors" })
    await mockRedis(page)
    const shot = async (name: string) => {
      await stillFrame(page)
      await page.screenshot({ path: `${shots}/after-redis-${name}-${width}.png` })
    }
    await page.goto(KEYS)
    await expect(rail(page)).toBeVisible()
    await shot("keys")
    await page.goto(`${KEYS}?key=user%3A1%3Aprofile`)
    await expect(pane(page).getByRole("heading", { name: "user:1:profile" })).toBeVisible()
    await shot("key")
    await page.goto(CONSOLE)
    await expect(head(page)).toBeVisible()
    await shot("console")
  }
})

test.describe("touch key list", () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } })

  test("the last Redis key stays reachable at the touch row height", async ({ page }) => {
    const keys = Object.fromEntries(
      Array.from({ length: 160 }, (_, i) => [`key-${i}`, { type: "string", value: "val" }]),
    )
    await mockRedis(page, { keys })
    await page.goto(KEYS)
    await rail(page)
      .getByRole("group", { name: "Arrangement" })
      .getByRole("button", { name: "List" })
      .tap()
    const list = rail(page).getByRole("group", { name: "Keys", exact: true })
    const scroller = list.locator(":scope > div").first()
    for (const viewport of [
      { width: 1024, height: 768 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport)
      await expect.poll(() => scroller.evaluate((el) => el.scrollHeight)).toBe(160 * 44)
      await scroller.evaluate((el) => {
        el.scrollTop = el.scrollHeight
      })
      await expectPressBox(list.getByRole("button", { name: "Open key-159", exact: true }))
    }
  })
})

async function writeJsonText(page: Page, value: string) {
  const lines = pane(page).locator(".monaco-editor .view-lines")
  await replaceEditorDocument(lines, value)
  await expect(pane(page).getByText("Unsaved changes", { exact: true })).toBeVisible()
}

for (const width of [390, 1280]) {
  test.describe(`RedisJSON Text at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width === 390 })

    test("Back restores the edited key and path, and Revert leaves other drafts alone", async ({
      page,
    }) => {
      const redis = await mockRedis(page, {
        db: 3,
        features: { json: true },
        keys: {
          profile: { type: "ReJSON-RL", json: '{"tag":"old"}', jsonPaths: { "$.tag": '"old"' } },
          other: { type: "ReJSON-RL", json: '{"tag":"separate"}' },
        },
      })
      await page.goto(`${KEYS}?key=profile`)
      const key = pane(page)
      const lines = key.locator(".monaco-editor .view-lines")
      const dirty = key.getByText("Unsaved changes", { exact: true })
      const path = key.getByRole("textbox", { name: "Path", exact: true })

      await key.getByRole("button", { name: "Text", exact: true }).click()
      await expect(lines).toContainText("old", { timeout: 15_000 })
      const root = '{"tag":"redisjson-draft-root"}'
      await writeJsonText(page, root)
      await path.fill("$.tag")
      await path.press("Enter")
      await expect(lines).toHaveText('"old"')
      await expect(dirty).toHaveCount(0)
      await writeJsonText(page, '"redisjson-draft-tag"')
      await path.press("Enter")
      await expect(lines).toContainText("redisjson-draft-tag")

      if (width === 390) await showPane(page, "Keys")
      await rail(page).getByRole("button", { name: "Open other", exact: true }).click()
      await expect(key.locator("[data-slot=redis-json-tree]")).toContainText("separate")
      await expect(dirty).toHaveCount(0)
      await key.getByRole("button", { name: "Text", exact: true }).click()
      await expect(lines).toContainText("separate")
      await writeJsonText(page, '"redisjson-draft-other"')
      await page.goBack()
      await expect(path).toHaveValue("$.tag")
      await expect(lines).toContainText("redisjson-draft-tag")
      await expect(dirty).toBeVisible()
      expect(redis.asked("/keys/value")).toHaveLength(0)
      expect(
        await page.evaluate(() =>
          [location.href, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some(
            (value) => value.includes("redisjson-draft-"),
          ),
        ),
      ).toBe(false)

      await key.getByRole("button", { name: "Revert", exact: true }).click()
      await expect(lines).toHaveText('"old"')
      await path.fill("$")
      await path.press("Enter")
      await expect(lines).toHaveText(root)
      const save = key.getByRole("button", { name: "Save", exact: true })
      await save.click()
      await expect(dirty).toHaveCount(0)
      await expect(lines).toContainText("redisjson-draft-root")
      await expect(save).toBeDisabled()
      expect(redis.asked("/keys/value").map((call) => call.body)).toEqual([
        { key: "profile", type: "json", path: "$", value: root },
      ])
      await page.goForward()
      await expect(lines).toContainText("redisjson-draft-other")
      await expect(dirty).toBeVisible()
    })
  })
}

test("RedisJSON Text checks a root draft against the document after a nested save", async ({
  page,
}) => {
  const redis = await mockRedis(page, {
    features: { json: true },
    keys: {
      profile: { type: "ReJSON-RL", json: '{"a":1,"b":1}', jsonPaths: { "$.b": "1" } },
    },
  })
  await page.goto(`${KEYS}?key=profile`)
  const key = pane(page)
  const lines = key.locator(".monaco-editor .view-lines")
  const path = key.getByRole("textbox", { name: "Path", exact: true })
  const save = key.getByRole("button", { name: "Save", exact: true })
  await key.getByRole("button", { name: "Text", exact: true }).click()
  await expect(lines).toContainText('"a"', { timeout: 15_000 })
  const draft = '{"a":2,"b":1}'
  await writeJsonText(page, draft)
  await path.fill("$.b")
  await path.press("Enter")
  await expect(lines).toHaveText("1")
  await writeJsonText(page, "2")
  await save.click()
  await expect(key.getByText("Unsaved changes", { exact: true })).toHaveCount(0)
  await expect(lines).toHaveText("2")
  expect(redis.asked("/keys/value").map((call) => call.body)).toEqual([
    { key: "profile", type: "json", path: "$.b", value: "2" },
  ])
  // The fixture holds path matches separately. Reflect the nested write in the next root read.
  redis.keys.profile.json = '{"a":1,"b":2}'
  await path.fill("$")
  await path.press("Enter")
  await expect(lines).toHaveText(draft)
  const warning = key.getByRole("alert").filter({ hasText: "This value changed in Redis" })
  await expect(warning).toBeVisible()
  await expect(save).toBeDisabled()
  await writeJsonText(page, '{"a":3,"b":1}')
  await expect(save).toBeDisabled()
  await lines.click()
  await expect(key.locator(".monaco-editor.focused")).toBeVisible()
  await page.keyboard.press("ControlOrMeta+s")
  await warning.getByRole("button", { name: "Current value in Redis" }).click()
  await expect(warning.locator("pre")).toContainText('"b": 2')
  await warning.getByRole("button", { name: "Keep draft" }).click()
  await expect(save).toBeEnabled()
  expect(redis.asked("/keys/value")).toHaveLength(1)
  const merged = '{"a":3,"b":2}'
  await writeJsonText(page, merged)
  await save.click()
  await expect.poll(() => redis.keys.profile.json).toBe(merged)
})

test("RedisJSON Text waits for a pending save on Back and keeps the later edit", async ({
  page,
}) => {
  const redis = await mockRedis(page, {
    features: { json: true },
    keys: {
      profile: { type: "ReJSON-RL", json: '"original"' },
      other: { type: "ReJSON-RL", json: '"separate"' },
    },
  })
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/databases/4/keys/value*", async (route) => {
    await held
    await route.fallback()
  })
  await page.goto(`${KEYS}?key=profile`)
  const key = pane(page)
  const lines = key.locator(".monaco-editor .view-lines")
  await key.getByRole("button", { name: "Text", exact: true }).click()
  await expect(lines).toHaveText('"original"', { timeout: 15_000 })
  await writeJsonText(page, '"submitted"')
  const reads = () =>
    redis.asked("/keys/members").filter((call) => call.query.get("key") === "profile")
  const before = reads().length
  try {
    const writing = page.waitForRequest("**/api/v1/databases/4/keys/value*")
    await key.getByRole("button", { name: "Save", exact: true }).click()
    await writing
    await writeJsonText(page, '"later"')
    await rail(page).getByRole("button", { name: "Open other", exact: true }).click()
    await expect(key.locator("[data-slot=redis-json-tree]")).toContainText("separate")
    await page.goBack()
    await expect(key.getByRole("textbox", { name: "Path", exact: true })).toBeVisible()
    expect(reads()).toHaveLength(before)
  } finally {
    release()
  }
  await expect(lines).toHaveText('"later"')
  await expect(key.getByRole("button", { name: "Save", exact: true })).toBeEnabled()
  expect(redis.asked("/keys/value").map((call) => call.body)).toEqual([
    { key: "profile", type: "json", path: "$", value: '"submitted"' },
  ])
  await key.getByRole("button", { name: "Revert", exact: true }).click()
  await expect(lines).toHaveText('"submitted"')
})

test("RedisJSON Tree waits for a delayed Text save and a successful reread before appending", async ({
  page,
}) => {
  const redis = await mockRedis(page, {
    features: { json: true },
    keys: { profile: { type: "ReJSON-RL", json: "[1]" } },
  })
  const held = hold()
  await page.route("**/api/v1/databases/4/keys/value*", async (route) => {
    await held.until
    await route.fallback()
  })
  let failed = false
  await page.route("**/api/v1/databases/4/keys/members*", async (route) => {
    if (failed || redis.keys.profile.json !== "[2]") return route.fallback()
    failed = true
    return refuse(route, 502, "connect_failed", "The document could not be read.")
  })
  await page.goto(`${KEYS}?key=profile`)
  const key = pane(page)
  const tree = key.locator("[data-slot=redis-json-tree]")
  const add = tree.getByRole("button", { name: "Add to the document" })
  await expect(add).toHaveCount(1)
  await key.getByRole("button", { name: "Text", exact: true }).click()
  await expect(key.locator(".monaco-editor .view-lines")).toContainText("1", { timeout: 15_000 })
  await writeJsonText(page, "[2]")
  try {
    const writing = page.waitForRequest("**/api/v1/databases/4/keys/value*")
    await key.getByRole("button", { name: "Save", exact: true }).click()
    await writing
    await key.getByRole("button", { name: "Tree", exact: true }).click()
    await expect(tree.getByRole("button", { name: "Copy the value of the document" })).toHaveCount(
      1,
    )
    await expect(tree.getByRole("button", { name: /^(Add to|Edit|Remove) / })).toHaveCount(0)
  } finally {
    held.release()
  }
  const retry = key.getByRole("button", { name: "Try again" })
  await expect(retry).toBeVisible()
  await expect(add).toHaveCount(0)
  await retry.click()
  await expect(tree.getByText("2", { exact: true })).toBeVisible()
  await add.click()
  const dialog = page.getByRole("dialog", { name: "Add to document" })
  await dialog.getByRole("textbox", { name: "Value, as JSON" }).fill("3")
  await dialog.getByRole("button", { name: "Add", exact: true }).click()
  await expect
    .poll(() => redis.asked("/keys/value").map((call) => call.body))
    .toEqual([
      { key: "profile", type: "json", path: "$", value: "[2]" },
      { key: "profile", type: "json", path: "$", value: "[2,3]" },
    ])
})

test("RedisJSON waits for a matching read after a lost save reply and keeps later typing", async ({
  page,
}) => {
  const redis = await mockRedis(page, {
    features: { json: true },
    keys: { profile: { type: "ReJSON-RL", json: "[1]" } },
    loseFirstJsonReply: true,
  })
  await page.goto(`${KEYS}?key=profile`)
  const key = pane(page)
  const tree = key.locator("[data-slot=redis-json-tree]")
  const lines = key.locator(".monaco-editor .view-lines")
  const text = key.getByRole("button", { name: "Text", exact: true })
  const save = key.getByRole("button", { name: "Save", exact: true })
  await text.click()
  await expect(lines).toContainText("1", { timeout: 15_000 })
  await writeJsonText(page, "[2]")

  const write = hold()
  const read = hold()
  await page.route("**/api/v1/databases/4/keys/value*", async (route) => {
    await write.until
    await route.fallback()
  })
  try {
    const writing = page.waitForRequest("**/api/v1/databases/4/keys/value*")
    await save.click()
    await writing
    await writeJsonText(page, "[4]")
    await key.getByRole("button", { name: "Tree", exact: true }).click()
    await page.route(
      "**/api/v1/databases/4/keys/members*",
      async (route) => {
        await read.until
        return json(route, {
          key: "another",
          db: 0,
          type: "ReJSON-RL",
          rows: [],
          json: { path: "$", matches: [[1]], bytes: 3 },
        })
      },
      { times: 1 },
    )
    const reading = page.waitForRequest("**/api/v1/databases/4/keys/members*")
    write.release()
    await reading
    expect(redis.keys.profile.json).toBe("[2]")
    await expect(tree.getByRole("button", { name: /^(Add to|Edit|Remove) / })).toHaveCount(0)
    await text.click()
    await expect(save).toHaveCount(0)
  } finally {
    write.release()
    read.release()
  }
  const retry = key.getByRole("button", { name: "Try again" })
  await expect(retry).toBeVisible()
  await expect(save).toHaveCount(0)
  await retry.click()
  await expect(lines).toHaveText("[4]")
  await expect(save).toBeDisabled()
  await key.getByRole("button", { name: "Current value in Redis" }).click()
  await expect(key.getByRole("alert").locator("pre")).toHaveText("[ 2 ]")
  await key.getByRole("button", { name: "Tree", exact: true }).click()
  await tree.getByRole("button", { name: "Add to the document" }).click()
  const dialog = page.getByRole("dialog", { name: "Add to document" })
  await dialog.getByRole("textbox", { name: "Value, as JSON" }).fill("3")
  await dialog.getByRole("button", { name: "Add", exact: true }).click()
  await expect
    .poll(() => redis.asked("/keys/value").map((call) => call.body))
    .toEqual([
      { key: "profile", type: "json", path: "$", value: "[2]" },
      { key: "profile", type: "json", path: "$", value: "[2,3]" },
    ])
})

test("RedisJSON only restores a failed Tree append if the array is unchanged", async ({ page }) => {
  const redis = await mockRedis(page, {
    features: { json: true },
    keys: { profile: { type: "ReJSON-RL", json: "[1]" } },
    loseFirstJsonReply: true,
  })
  // First an empty reply without a commit, then a committed append with its reply lost.
  await page.route("**/api/v1/databases/4/keys/value*", (route) => route.fulfill({ body: "" }), {
    times: 1,
  })
  await page.goto(`${KEYS}?key=profile`)
  const key = pane(page)
  const tree = key.locator("[data-slot=redis-json-tree]")
  const add = tree.getByRole("button", { name: "Add to the document" })
  const dialog = page.getByRole("dialog", { name: "Add to document" })
  const input = dialog.getByRole("textbox", { name: "Value, as JSON" })
  const submit = dialog.getByRole("button", { name: "Add", exact: true })
  await add.click()
  await input.fill("3")
  await submit.click()
  await expect(key.getByText("Could not confirm the change")).toBeVisible()
  await add.click()
  await expect(input).toHaveValue("3")
  await submit.click()
  await expect(tree.getByText("3", { exact: true })).toBeVisible()
  await key.getByRole("button", { name: "Your change" }).click()
  await expect(key.getByRole("alert").locator("pre")).toContainText("3")
  await add.click()
  await expect(input).toHaveValue("")
  expect(redis.keys.profile.json).toBe("[1,3]")
  expect(redis.asked("/keys/value")).toHaveLength(1)
})

test("RedisJSON Text must review a draft after Tree replaces the array", async ({ page }) => {
  const redis = await mockRedis(page, {
    features: { json: true },
    keys: { profile: { type: "ReJSON-RL", json: "[1]" } },
  })
  await page.goto(`${KEYS}?key=profile`)
  const key = pane(page)
  const lines = key.locator(".monaco-editor .view-lines")
  const text = key.getByRole("button", { name: "Text", exact: true })
  await text.click()
  await expect(lines).toContainText("1", { timeout: 15_000 })
  await writeJsonText(page, "[2]")
  await key.getByRole("button", { name: "Tree", exact: true }).click()
  await key.getByRole("button", { name: "Add to the document" }).click()
  const dialog = page.getByRole("dialog", { name: "Add to document" })
  await dialog.getByRole("textbox", { name: "Value, as JSON" }).fill("3")
  await dialog.getByRole("button", { name: "Add", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await text.click()
  await expect(lines).toHaveText("[2]")
  await expect(
    key.getByRole("alert").filter({ hasText: "This value changed in Redis" }),
  ).toBeVisible()
  await expect(key.getByRole("button", { name: "Save", exact: true })).toBeDisabled()
  await lines.click()
  await page.keyboard.press("ControlOrMeta+s")
  await key.getByRole("button", { name: "Revert", exact: true }).click()
  await expect(lines).toContainText("3")
  expect(redis.asked("/keys/value").map((call) => call.body)).toEqual([
    { key: "profile", type: "json", path: "$", value: "[1,3]" },
  ])
})

test.describe("touch JSON documents", () => {
  test.use({ hasTouch: true })

  for (const width of [390, 820]) {
    test(`editing a nested Redis value targets only its path at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      const redis = await mockRedis(page, {
        features: { json: true },
        keys: {
          "doc:1": { type: "ReJSON-RL", json: '{"id":12345678901234567890,"tags":["a"]}' },
        },
      })
      await page.goto(`${KEYS}?key=doc%3A1`)
      const tree = pane(page).locator("[data-slot=redis-json-tree]")
      const actions = tree.getByRole("button", { name: "Actions for 0", exact: true })
      await expect(actions).toBeVisible()
      await tree.getByRole("button", { name: "Collapse tags" }).tap()
      await expect(actions).toHaveCount(0)
      await tree.getByRole("button", { name: "Expand tags" }).tap()

      expect(await tree.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await actions.tap({ position: { x: 22, y: 2 } })
      const menu = page.getByRole("menu")
      await expect(menu.getByRole("menuitem")).toHaveText([
        "Copy path",
        "Copy value",
        "Edit",
        "Remove",
      ])
      await menu.getByRole("menuitem", { name: "Edit", exact: true }).tap()
      const dialog = page.getByRole("dialog", { name: "Edit value" })
      const value = dialog.getByRole("textbox", { name: "Value, as JSON" })
      await expect(value).toHaveValue('"a"')
      await value.fill('"changed"')
      await dialog.getByRole("button", { name: "Save value" }).tap()
      await expect
        .poll(() => redis.asked("/keys/value").map((call) => call.body))
        .toEqual([{ key: "doc:1", type: "json", path: "$.tags[0]", value: '"changed"' }])
    })
  }
})

test.describe("touch Redis members", () => {
  test.use({ hasTouch: true })

  for (const width of [390, 1024]) {
    test(`a field's menu, expiry and inline edit have separate targets at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 })
      const limited = width === 1024
      const redis = await mockRedis(page, {
        limited,
        features: { hashFieldTtl: true },
      })
      await page.goto(`${KEYS}?key=user%3A1%3Aprofile`)
      const table = pane(page).getByRole("table")
      await expect(table).toHaveAttribute("data-shape", width === 390 ? "stacked" : "columns")
      const actions = table.getByRole("button", { name: "Actions for plan" })
      await actions.tap({ position: { x: 2, y: 41 } })
      const menu = page.getByRole("menu")
      await expect(menu.getByRole("menuitem")).toHaveText(
        limited ? ["Copy", "Edit"] : ["Copy", "Edit", "Remove"],
      )
      await page.keyboard.press("Escape")
      await expect(menu).toHaveCount(0)

      const expiry = table.getByRole("button", { name: /^Expiry of plan:/ })
      await expiry.tap({ position: { x: 2, y: 2 } })
      const popup = page.locator("[data-slot=popover-content]")
      await expect(popup.getByLabel("Time to live")).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(popup).toHaveCount(0)

      const edit = table.getByRole("button", { name: "Edit the value of plan" })
      const value = table.getByRole("textbox", { name: "the value of plan" })
      await edit.tap()
      await expect(value).toHaveCSS("font-size", "16px")
      await expect(value).toHaveCSS("height", "44px")
      await expect
        .poll(() =>
          table.locator("xpath=..").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        )
        .toBe(true)
      await value.fill("discard this")
      // Tap the adjacent edges of the two controls. Neither may press the other.
      await table
        .getByRole("button", { name: "Discard the edit of the value of plan" })
        .tap({ position: { x: 2, y: 22 } })
      await expect(edit).toHaveText("pro")
      expect(redis.asked("/keys/value")).toHaveLength(0)

      await edit.tap()
      await value.fill("enterprise")
      await table
        .getByRole("button", { name: "Save the value of plan" })
        .tap({ position: { x: 41, y: 22 } })
      await expect
        .poll(() => redis.asked("/keys/value").map((call) => call.body))
        .toEqual([{ key: "user:1:profile", type: "hash", field: "plan", value: "enterprise" }])
      expect(redis.asked("/keys").some((call) => call.method === "DELETE")).toBe(false)
    })
  }
})

test.describe("compact Redis readings", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("client identity, last command and Disconnect stay on one client", async ({ page }) => {
    const address = "[2001:db8:1111:2222:3333:4444:5555:6666]:51000"
    const redis = await mockRedis(page, {
      clients: [
        {
          id: 7,
          addr: address,
          name: "worker",
          user: "default",
          db: 0,
          command: "BLPOP",
          flags: "b",
          ageSeconds: 600,
          idleSeconds: 2,
          totalMemory: 20000,
          self: false,
        },
        {
          id: 9,
          addr: "127.0.0.1:40000",
          name: "",
          user: "default",
          db: 0,
          command: "CLIENT LIST",
          flags: "N",
          ageSeconds: 0,
          idleSeconds: 0,
          totalMemory: 30000,
          self: true,
        },
      ],
    })
    await page.goto(`${PERFORMANCE}?view=clients`)
    const list = page.getByRole("list", { name: "Connected clients" })
    const worker = list.getByRole("button", { name: /Details for client 7 / })
    const self = list.getByRole("button", { name: /Details for client 9 / })
    await expect(self).toContainText("this dashboard")
    await expect(worker).toContainText(address)
    await expect(worker).toContainText("blocked")
    await expect(worker).toContainText("BLPOP")
    await expect(list.getByRole("button", { name: /Actions for/ })).toHaveCount(1)
    // A landscape phone has room for the readings but used to lose Disconnect
    // beyond the right edge. Long IPv6 addresses must also fit at a desk.
    await page.setViewportSize({ width: 844, height: 390 })
    const actions = list.getByRole("button", { name: /Actions for client 7 / })
    await actions.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
    await expectPressBox(actions)
    await page.setViewportSize({ width: 1280, height: 900 })
    const disconnect = page.getByRole("button", { name: "Disconnect worker" })
    await expect(disconnect).toBeVisible()
    const table = page.locator('[data-slot="table-container"]').filter({ has: disconnect })
    await expect(table).toContainText(address)
    await expectPressBox(disconnect)
    expect(await table.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      await expectPressBox(worker)
      expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    await worker.press("Enter")
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText(address)
    await expect(dialog).toContainText("db0")
    await expect(dialog).toContainText("Memory")
    await page.keyboard.press("Escape")
    await expect(worker).toBeFocused()
    await actions.click()
    await page.getByRole("menuitem", { name: "Disconnect" }).click()
    await expect(dialog).toContainText(address)
    expect(redis.asked("/redis/clients/kill")).toHaveLength(0)
    await dialog.getByRole("button", { name: "Disconnect", exact: true }).click()
    await expect.poll(() => redis.asked("/redis/clients/kill").at(-1)?.body).toEqual({ id: 7 })
  })

  test("command details return to the selected ranking and a missing count stays unknown", async ({
    page,
  }) => {
    await mockRedis(page)
    await page.route("**/api/v1/databases/4/redis/commandstats", (route) =>
      json(route, {
        commands: [
          { command: "GET", calls: 10, usec: 100, usecPerCall: 10, failed: 0, p50Us: 3, p99Us: 48 },
          { command: "SLOWLOG GET", calls: 1, usec: 50, usecPerCall: 50 },
        ],
        totalCalls: 11,
        totalUsec: 150,
        sampledAtMs: Date.now(),
      }),
    )
    // The Redis view picker replaces its address. Enter Performance via
    // the sidebar to leave a real same-document entry under the detail.
    await page.goto(KEYS)
    await page.getByRole("button", { name: "Toggle the sidebar", exact: true }).tap()
    await page.getByRole("link", { name: /^Performance/ }).tap()
    await expect(page).toHaveURL(/\/databases\/4\/performance/)
    await choosePageView(page, "Commands")
    const rows = page.getByRole("list", { name: "Command rankings" }).getByRole("listitem")
    await expect(rows.first()).toContainText("Failed 0")
    await page.getByRole("button", { name: "Time per call" }).click()
    await expect(rows.first()).toContainText("SLOWLOG GET")
    await expect(rows.first()).toContainText("Time per call 50 µs")
    await expect(rows.first()).toContainText("Failed —")
    const get = rows.last().getByRole("button")
    await get.press("Space")
    await expect(page.getByRole("dialog")).toContainText("48 µs")
    await page.evaluate(() => history.back())
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(get).toBeFocused()
    await expect(rows.first()).toContainText("SLOWLOG GET")
    await expect(page.getByRole("button", { name: "Time per call" })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
  })

  test("each numbered database keeps its key count, expiry details and Data link", async ({
    page,
  }) => {
    await mockRedis(page)
    await page.goto(`${PERFORMANCE}?db=7`)
    const list = page.getByRole("list", { name: "Database readings" })
    const details = list.getByRole("button", { name: "Details for db7" })
    await expect(details).toContainText("Keys 41")
    await expect(details).toContainText("selected")
    await details.click()
    await expect(page.getByRole("dialog")).toContainText("Set to expire")
    await expect(page.getByRole("dialog")).toContainText("Average time left")
    await page.keyboard.press("Escape")
    await list.getByRole("button", { name: "Open db7 in Data" }).click()
    await expect(page).toHaveURL(/\/data\?.*db=7/)
  })
})

test.describe("member editors", () => {
  test("the empty field also needs an explicit replacement, even after a retry", async ({
    page,
  }) => {
    const redis = await mockRedis(page)
    await page.goto(`${KEYS}?key=user%3A1%3Aprofile`)
    await pane(page).getByRole("button", { name: "Add field" }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByLabel("Value", { exact: true }).fill("next")
    await dialog.getByRole("button", { name: "Save field" }).click()
    await expect(dialog.getByRole("status")).toContainText("(empty)")
    expect(redis.asked("/keys/value")).toHaveLength(0)
    await page.keyboard.press("Escape")
    await pane(page).getByRole("button", { name: "Add field" }).click()
    await expect(dialog.getByLabel("Value", { exact: true })).toHaveValue("next")
    await dialog.getByRole("button", { name: "Save field" }).click()
    await dialog.getByRole("button", { name: "Replace its value" }).click()
    await expect
      .poll(() => redis.asked("/keys/value").at(-1)?.body)
      .toEqual({ key: "user:1:profile", type: "hash", field: "", value: "next" })
  })

  test("a partial scan cannot authorise a silent replacement of an unseen field", async ({
    page,
  }) => {
    const rows = Array.from({ length: 305 }, (_, i) => ({ field: `name${i}`, value: `value${i}` }))
    rows.push({ field: "", value: "old" })
    const redis = await mockRedis(page, { keys: { "user:1:profile": { type: "hash", rows } } })
    await page.goto(`${KEYS}?db=7&key=user%3A1%3Aprofile`)
    await pane(page).getByRole("button", { name: "Add field" }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByLabel("Value", { exact: true }).fill("next")
    await dialog.getByRole("button", { name: "Save field" }).click()
    await expect(dialog.getByRole("status")).toContainText("could not check the whole hash")
    await expect(dialog.getByRole("button", { name: "Save or replace" })).toBeVisible()
    expect(redis.asked("/keys/value")).toEqual([])
    await dialog.getByLabel("Field", { exact: true }).fill("unique")
    await expect(dialog.getByRole("button", { name: "Save or replace" })).toHaveCount(0)
    await dialog.getByRole("button", { name: "Save field" }).click()
    await expect(dialog).toBeHidden()
    expect(redis.asked("/keys/value").map((r) => r.body)).toEqual([
      { type: "hash", key: "user:1:profile", field: "unique", value: "next" },
    ])
  })

  test("a score edit keeps exact binary bytes, validation and the matching confirmation", async ({
    page,
  }) => {
    const value = { base64: "//4AAQ==" }
    const redis = await mockRedis(page, {
      keys: { leaderboard: { type: "zset", rows: [{ value, score: 10 }] } },
    })
    await page.goto(`${KEYS}?db=7&key=leaderboard`)
    const member = pane(page).getByRole("row").last()
    await member.hover()
    await expect(member.getByRole("button", { name: /Rename/ })).toHaveCount(0)
    await member.getByRole("button", { name: /Edit the score/ }).click()
    const field = member.getByRole("textbox")
    await field.fill("NaN")
    await field.press("Enter")
    await expect(field).toBeFocused()
    await expect(field).toHaveAccessibleDescription("A score is a number, inf or -inf.")
    expect(redis.asked("/keys/value")).toHaveLength(0)
    await field.fill("-inf")
    await field.press("Enter")
    await expect
      .poll(() => redis.asked("/keys/value").at(-1)?.body)
      .toEqual({ key: "leaderboard", type: "zset", value, score: "-inf" })
    await expect(member.getByRole("button", { name: /Edit the score/ })).toBeFocused()
    await member.getByRole("button", { name: /^Remove / }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("db7")
    await expect(dialog).toContainText("-inf")
    await expect(dialog).toContainText("last member")
    expect(redis.asked("/keys").filter((c) => c.method === "DELETE")).toHaveLength(0)
    await dialog.getByRole("button", { name: "Remove member" }).click()
    await expect
      .poll(() => redis.asked("/keys").find((c) => c.method === "DELETE")?.body)
      .toEqual({ key: "leaderboard", type: "zset", member: value })
  })

  for (const type of ["set", "zset"]) {
    test(`${type} pages and searches with a reader role`, async ({ page }) => {
      const rows = Array.from({ length: 211 }, (_, index) => ({ value: `tag-${index}`, score: 1 }))
      const redis = await mockRedis(page, { viewer: true, keys: { tags: { type, rows } } })
      await page.goto(`${KEYS}?db=7&key=tags`)
      const key = pane(page)
      await key.getByRole("button", { name: "Load more" }).click()
      await expect.poll(() => redis.asked("/keys/members").at(-1)?.query.get("cursor")).toBe("200")
      const filter = key.getByLabel("Filter members")
      await expect(filter).toHaveAttribute("placeholder", "Members")
      await filter.fill("tag-210")
      await filter.press("Enter")
      await expect(key.getByRole("table")).toContainText("tag-210")
      await expect(key.getByRole("table")).not.toContainText("tag-209")
      const request = redis.asked("/keys/members").at(-1)!.query
      expect(request.get("db")).toBe("7")
      expect(request.get("match")).toBe("*tag-210*")
      expect(request.has("order")).toBe(false)
      await expect(
        key.getByRole("button", { name: /^(Add member|Remove |Edit |Rename)/ }),
      ).toHaveCount(0)
    })
  }
})

test.describe("narrow Redis controls", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 844 } })

  test("retains the typed member after refusal and returns to Add after insertion", async ({
    page,
  }) => {
    const redis = await mockRedis(page, { failing: /\/keys\/value$/ })
    await page.goto(`${KEYS}?key=leaderboard&db=7`)
    const key = pane(page)
    const min = key.getByLabel("Lowest score")
    await expect(min).toHaveAttribute("placeholder", "Min")
    await min.fill("bad")
    await min.press("Enter")
    await expect(min).toHaveAccessibleDescription(/Use a number/)
    expect(redis.asked("/keys/members").some((c) => c.query.get("min") === "bad")).toBe(false)
    await min.fill("(1")
    await min.press("Enter")
    await expect.poll(() => redis.asked("/keys/members").at(-1)?.query.get("min")).toBe("(1")
    const add = key.getByRole("button", { name: "Add member" })
    await add.tap()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("db7")
    const name = dialog.getByLabel("Member", { exact: true })
    await name.fill("Account:One")
    const score = dialog.getByLabel("Score", { exact: true })
    await score.fill("invalid")
    await expect(score).toHaveAttribute("aria-invalid", "true")
    await expect(dialog.getByRole("button", { name: "Add member" })).toBeDisabled()
    await score.fill("30")
    await score.press("Enter")
    await expect(dialog.getByRole("alert")).toBeVisible()
    await expect(name).toHaveValue("Account:One")
    redis.heal()
    await score.press("Enter")
    await expect(dialog).toHaveCount(0)
    await expect(add).toBeFocused()
    await expect(key.getByRole("table")).toContainText("Account:One")
    expect(redis.asked("/keys/value").at(-1)?.body).toEqual({
      key: "leaderboard",
      type: "zset",
      score: 30,
      value: "Account:One",
    })
  })

  test("the key type picker keeps the name and database, separating documents and plain values", async ({
    page,
  }) => {
    const redis = await mockRedis(page, { features: { json: true } })
    await page.goto(`${KEYS}?db=7`)
    await rail(page).getByRole("button", { name: "New key" }).tap()
    const dialog = page.getByRole("dialog", { name: "New key in db7" })
    const key = dialog.getByLabel("Key name")
    await expect(key).toBeFocused()
    await key.fill("User:ONE:Record")
    await dialog.getByLabel("Value", { exact: true }).fill("not JSON")
    const kind = dialog.getByRole("combobox", { name: "Type of key" })
    for (const [name, field] of [
      ["Hash", "First field"],
      ["List", "First element"],
      ["Set", "First member"],
      ["Sorted set", "Score"],
      ["Stream", "Field 1 name"],
      ["JSON", "Document, as JSON"],
    ]) {
      await kind.tap()
      await page.getByRole("option", { name, exact: true }).tap()
      await expect(key).toHaveValue("User:ONE:Record")
      await expect(dialog.getByLabel(field, { exact: true })).toBeVisible()
    }
    const document = dialog.getByLabel("Document, as JSON")
    await expect(document).toHaveValue("")
    await document.fill('{"n":')
    await expect(dialog.getByRole("button", { name: "Create key" })).toBeDisabled()
    await document.fill('{"n":1}')
    await dialog.getByRole("button", { name: "Create key" }).tap()
    await expect
      .poll(() => redis.asked("/keys/value").at(-1)?.body)
      .toEqual({ key: "User:ONE:Record", type: "json", create: true, value: '{"n":1}' })
    expect(redis.asked("/keys/value").at(-1)?.query.get("db")).toBe("7")
  })

  test("type choices fit, bulk preview stays separate and a stream has one group action", async ({
    page,
  }) => {
    const redis = await mockRedis(page)
    await page.goto(KEYS)
    await showPane(page, "Keyspace")
    await expectPressBoxes(page.locator("[data-slot=redis-composition] button"))
    await showPane(page, "Keys")
    await rail(page).getByRole("button", { name: "More key actions" }).tap()
    await page.getByRole("menuitem", { name: "Bulk actions…" }).tap()
    const dialog = page.getByRole("dialog", { name: "Bulk actions" })
    const types = dialog.getByRole("group", { name: "Only keys of type" })
    await expectPressBoxes(types.getByRole("button"))
    await dialog.getByLabel("Pattern").fill("stream:*")
    await types.getByRole("button", { name: "Stream", exact: true }).tap()
    await dialog.getByRole("button", { name: "Count", exact: true }).tap()
    await expect
      .poll(() => redis.asked("/keys/bulk").at(-1)?.body)
      .toMatchObject({ type: "stream", pattern: "stream:*", dryRun: true })
    await dialog.getByRole("button", { name: "Cancel" }).tap()
    expect(redis.asked("/keys/bulk")).toHaveLength(1)
    await page.goto(`${KEYS}?key=stream%3Aorders`)
    const groups = pane(page).getByRole("button", { name: /^Consumer groups/ })
    await groups.tap()
    const create = pane(page).getByRole("button", { name: "New group" })
    await expect(create).toHaveCount(1)
    await create.tap()
    await page.getByLabel("Group name").fill("workers")
    await page.getByRole("button", { name: "Create group" }).tap()
    await expect(groups).toContainText("1")
    await expect(pane(page)).toContainText("2 entries")
    await expect(create).toHaveCount(1)
  })

  test("a long current key stays selected when switching Tree and List", async ({ page }) => {
    const name = "User:124:" + "Aa".repeat(80)
    await mockRedis(page, { keys: { [name]: { type: "set", rows: [{ value: "tag" }] } } })
    await page.goto(`${KEYS}?db=7&key=${encodeURIComponent(name)}&pattern=User%3A*`)
    await showPane(page, "Keys")
    for (const mode of ["List", "Tree"]) {
      await rail(page)
        .getByRole("group", { name: "Arrangement" })
        .getByRole("button", { name: mode })
        .tap()
      const row = rail(page).getByRole("button", { name: `Open ${name}`, exact: true })
      await expect(row).toHaveAttribute("aria-current", "true")
      await expect(row).toHaveAccessibleDescription("Set")
      const params = new URL(page.url()).searchParams
      expect([params.get("db"), params.get("key"), params.get("pattern")]).toEqual([
        "7",
        name,
        "User:*",
      ])
    }
  })
})

test.describe("console controls on touch", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("command completions stay inside the console and follow the active choice in landscape", async ({
    page,
  }) => {
    await mockRedis(page)
    const names = ["GET", "GETEX", "GETDEL", "GETBIT", "GETSET", "GETRANGE", "GEOADD", "GEODIST"]
    await page.route("**/api/v1/databases/4/redis/commands**", (route) =>
      json(route, {
        flavor: "redis",
        version: "7.4.1",
        documented: true,
        commands: names.map((name) => ({
          name,
          group: "string",
          summary: "A command description",
          syntax: "key",
          arity: -2,
          flags: [],
          categories: [],
          class: "read",
          admin: false,
        })),
      }),
    )
    await page.goto(CONSOLE)
    const prompt = page.getByRole("combobox", { name: "Command" })
    await prompt.fill("g")
    const options = page.getByRole("listbox", { name: "Commands" })
    await expect(options.getByRole("option")).toHaveCount(8)
    await page.setViewportSize({ width: 844, height: 390 })
    const log = page.getByRole("log", { name: "Console transcript" })
    await expect
      .poll(async () => (await options.boundingBox())!.y - (await log.boundingBox())!.y)
      .toBeGreaterThanOrEqual(-1)
    await expect(options.getByRole("option").first()).toBeInViewport({ ratio: 1 })
    await prompt.press("ArrowUp")
    const last = options.getByRole("option").last()
    await expect(last).toHaveAttribute("aria-selected", "true")
    await expect(last).toBeInViewport({ ratio: 1 })
    await prompt.press("Tab")
    await expect(prompt).toHaveValue(/^G\w+ $/)
    await expect(log).toContainText("Nothing has been run yet")
  })

  test("examples, command groups and the database picker have independent touch areas", async ({
    page,
  }) => {
    const redis = await mockRedis(page)
    await page.goto(`${CONSOLE}?db=7`)
    await expectTextFits(page.getByText(/Tab completes a command · Ctrl\+L/))
    const log = page.getByRole("log", { name: "Console transcript" })
    const prompt = page.getByRole("combobox", { name: "Command" })
    await expectPressBoxes(log.getByRole("button"))
    const size = log.getByRole("button", { name: "DBSIZE" })
    const { width, height } = (await size.boundingBox())!
    await size.tap({ position: { x: width / 2, y: height - 1 } })
    await expect(prompt).toHaveValue("DBSIZE")
    expect(redis.asked("/redis/command")).toHaveLength(0)
    for (let i = 0; i < 9; i++) {
      await prompt.fill(`GET session:${i}`)
      await prompt.press("Enter")
      await expect(log.locator("[data-slot=redis-console-entry]")).toHaveCount(i + 1)
    }
    await prompt.fill("GET unfinished")
    await page.setViewportSize({ width: 390, height: 600 })
    await log.evaluate((el) => {
      el.scrollTop = 17
    })
    await expect.poll(() => log.evaluate((el) => el.scrollTop)).toBe(17)
    await showPane(page, "Commands")
    const helper = page.locator("[data-slot=redis-command-helper]")
    const hide = helper.getByRole("button", { name: "Hide the commands" })
    await expectPressBox(hide)
    await expect(page.getByRole("button", { name: "database: db7" })).toHaveCount(0)
    const groups = helper.locator("button[aria-expanded]")
    await expectPressBoxes(groups)
    const generic = helper.getByRole("button", { name: /^generic/ })
    await generic.tap({ position: { x: 60, y: 42 } })
    await expect(generic).toHaveAttribute("aria-expanded", "true")
    await hide.tap({ position: { x: 22, y: 1 } })
    await expect(prompt).toHaveValue("GET unfinished")
    await expect(page.getByRole("button", { name: "database: db7" })).toBeVisible()
    await expect(page.getByRole("listbox")).toHaveCount(0)
    expect(await log.evaluate((el) => el.scrollTop)).toBe(17)
  })

  test("the monitor states exposure and cost before each start and keeps the chosen database", async ({
    page,
  }) => {
    await mockRedis(page)
    let opened = 0
    await page.routeWebSocket("**/api/v1/databases/4/redis/monitor**", (socket) => {
      opened++
      socket.send(JSON.stringify({ type: "meta", data: { seconds: 30 }, ts: Date.now() }))
      socket.send(
        JSON.stringify({
          type: "commands",
          data: [
            { at: 1_790_882_554.5, db: 0, client: "10.0.0.5:51000", command: "GET", args: ["k"] },
          ],
          ts: Date.now(),
        }),
      )
    })
    await page.goto(`${CONSOLE}?db=7&view=monitor`)
    const warning = page.getByText(/A run shows every client's commands/)
    const start = page.getByRole("button", { name: "Start recording" })
    await expect(warning).toBeInViewport()
    await expect(start).toHaveAccessibleDescription(
      /all databases.*tokens and passwords.*slows the server/,
    )
    expect((await warning.boundingBox())!.y).toBeLessThan((await start.boundingBox())!.y)
    expect(opened).toBe(0)
    await start.tap()
    const stop = page.getByRole("button", { name: "Stop", exact: true })
    await expect(page.getByRole("log")).toContainText("GET")
    await page.setViewportSize({ width: 844, height: 390 })
    await expectPressBox(stop)
    await stop.tap()
    await expect(page.getByRole("button", { name: "Record again" })).toHaveAccessibleDescription(
      /slows the server/,
    )
    await choosePageView(page, "Console", true)
    await expect(page.getByRole("button", { name: "database: db7" })).toBeVisible()
    expect(opened).toBe(1)
  })

  test("listening folds the publisher and keeps its channel, draft and last message", async ({
    page,
  }) => {
    await mockRedis(page)
    await page.routeWebSocket("**/api/v1/databases/4/redis/subscribe**", (socket) => {
      socket.send(
        JSON.stringify({
          type: "meta",
          data: { seconds: 300, max: 5000, channels: [], patterns: ["*"] },
          ts: Date.now(),
        }),
      )
      socket.send(
        JSON.stringify({
          type: "messages",
          data: Array.from({ length: 50 }, (_, n) => ({
            channel: "orders.created",
            pattern: "*",
            payload: `order ${n}`,
            bytes: 8,
          })),
          ts: Date.now(),
        }),
      )
    })
    await page.goto(`${CONSOLE}?view=pubsub`)
    await page.getByTitle("Publish to orders.created").tap()
    const message = page.getByLabel("Message", { exact: true })
    await message.fill("Hold until reviewed")
    await page.getByRole("button", { name: "Listen", exact: true }).tap()
    await expect(message).toBeHidden()
    await page.setViewportSize({ width: 390, height: 530 })
    const last = page.getByRole("log", { name: "Published messages" }).getByText("order 49")
    await expect(last).toBeInViewport()
    await expectPressBox(page.getByRole("button", { name: "Stop", exact: true }))
    await page.getByRole("button", { name: "Publish", exact: true }).tap()
    await expect(message).toHaveValue("Hold until reviewed")
    await expect(page.getByLabel("Publish to", { exact: true })).toHaveValue("orders.created")
    await page.getByRole("button", { name: "Hide publisher" }).tap()
    await expect(last).toBeInViewport()
  })
})
